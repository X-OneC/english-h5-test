#!/usr/bin/env python3
"""英语口语判定服务（生产版，Pronunciada 服务端判定，2026-12-25 l 拍板上线）。

接口（nginx 反代 https://read.lumeny.cn/api/judge -> 127.0.0.1:8793）：
  POST /v1/judge   multipart/form-data:
      audio          WAV(16kHz 单声道优先)，请求体 <= 2MB、解码时长 <= 35s
      lesson_id      已发布课程 ID（如 p001），服务端据此查权威文本清单
      sentence_index 从 0 开始，服务端据此取权威目标句（不信客户端文本）
      text           可选一致性校验：与权威句不一致返回 400 TEXT_MISMATCH
      request_id     客户端 UUID，只作关联/定位，不与录音一起保存
      client         可选：h5 / miniprogram，只记元数据
  GET  /healthz    存活（不暴露细节）
  GET  /readyz     模型未加载完或过载时 503

合规（判完即删）：录音全程只在内存 bytearray 里处理，不落任何盘；
  禁用 multipart 磁盘临时文件（自带内存解析）；日志只记元数据
  （request_id/课/句/字节/时长/分数/耗时），不记音频、不记文本内容。
  无论成功失败，finally 里释放录音字节引用后才返回。

并发形态（ECS 压测 2026-12-25 定版）：单进程多线程，评分并发上限 4
  （信号量），有界等待：排队超 8 秒直接 503 retryable，绝不无限排队。
  多进程形态在 2核2G 上内存先爆，已验死，不用。

防刷：Referer 必须来自 https://read.lumeny.cn（与 model-sign 同口径，
  JUDGE_REQUIRE_REFERER=0 可关，供本机自测）；每 IP 限频 30 次/分钟、
  600 次/日、在途 <=2（产品合法用量：一课 6 句 + 重录重试远低于此；
  规格内测口径 10/分、100/日会误伤自家整套课 QA，故放宽并在此注明）。

评分口径：与端侧 pron-judge.mjs 的 adaptResult 逐项对齐（官方 scores +
  内容门 probGate + 完整度闸门 compGate + SNR<10 噪声豁免；原型
  VERIFY.md 已验 kid 五句与 H5 逐项差 0）。响应直接给 H5 页面形状。

运行：PRONUNCIADA_CACHE 须指向预置模型目录（模型不在 pip 包里，
  ECS 直连 HuggingFace 挂死，禁止首次请求现下载）。
  python3 judge_server.py [--port 8793] [--courses courses.json]
依赖：pronunciada 1.4.1，其余只用标准库。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import threading
import time
from collections import defaultdict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 2_000_000            # 请求体上限 2MB（与规格一致）
MAX_SECONDS = 35.0              # 解码后时长上限
PASS_LINE = 60                  # verdict 线（与端侧同口径）
WEAK_WORD_LINE = 80             # 逐词 <80 标弱
WEAK_PHONE_LINE = 60            # 音素 <60 标弱音
SCORE_CONCURRENCY = 4           # 评分并发上限（压测定版：线程形态）
QUEUE_DEADLINE = 8.0            # 排队截止秒数，超了 503
RATE_PER_MIN = 30
RATE_PER_DAY = 600
MAX_INFLIGHT_PER_IP = 2
REQUIRE_REFERER = os.environ.get("JUDGE_REQUIRE_REFERER", "1") == "1"
ALLOWED_REFERER_PREFIX = "https://read.lumeny.cn"

_scorer = None
_ready = threading.Event()
_score_slots = threading.Semaphore(SCORE_CONCURRENCY)
_ip_lock = threading.Lock()
_ip_minute: dict[str, deque] = defaultdict(deque)
_ip_day: dict[str, list] = defaultdict(lambda: [0, 0.0])   # ip -> [count, day_start]
_ip_inflight: dict[str, int] = defaultdict(int)
_courses: dict[str, list[str]] = {}


def get_scorer():
    global _scorer
    if _scorer is None:
        from pronunciada.scorer import Scorer
        _scorer = Scorer("en", precision="q4")
    return _scorer


def py_round(x: float) -> int:
    return math.floor(x + 0.5)


def estimate_snr(samples) -> float | None:
    """与端侧 pron-judge.mjs estimateSnr 同测法：20ms 帧电平 dB，
    SNR = p95 - p10(audible)。样本太短返回 None（按可信处理）。"""
    import numpy as np

    x = np.asarray(samples, dtype=np.float64).ravel()
    frame = 320
    n = len(x) // frame
    if n < 5:
        return None
    levels = []
    for f in range(n):
        seg = x[f * frame:(f + 1) * frame]
        var = float(((seg - seg.mean()) ** 2).mean())
        levels.append(10 * np.log10(var + 1e-12))
    levels.sort()
    audible = [v for v in levels if v > -90]

    def pct(arr, q):
        return arr[min(len(arr) - 1, max(0, int(q * len(arr))))]

    noise = pct(audible, 0.10) if audible else -90.0
    return float(pct(levels, 0.95) - noise)


def to_payload(res, elapsed_ms: int, snr: float | None = None) -> dict:
    """Pronunciada SentenceResult -> H5 页面同形结果（端侧 adaptResult 口径）。"""
    def pct(x):
        return py_round(100 * float(x)) if x is not None else None

    words = []
    for w in res.words or []:
        ws = pct(w.score)
        phones = []
        for p in w.phones or []:
            ps = pct(p.score)
            phones.append({"ipa": p.ipa, "pct": ps,
                           "weak": ps is not None and ps < WEAK_PHONE_LINE})
        omitted = bool(getattr(w, "omitted", False))
        words.append({"word": w.text, "pct": ws,
                      "weak": ws is not None and ws < WEAK_WORD_LINE,
                      "covered": not omitted, "omitted": omitted,
                      "phones": phones})

    scores = res.scores if isinstance(res.scores, dict) else {}
    total = pct(scores.get("total")) if scores.get("total") is not None else pct(res.prob)
    accuracy = pct(scores.get("accuracy"))
    completeness = pct(res.completeness)
    prob = float(res.prob) if res.prob is not None else 1.0

    score, acc, compl = total, accuracy, completeness
    prob_gate = (total or 0) < 50 and prob < 0.40
    trustworthy = snr is None or snr >= 10
    comp_gate = (compl is not None and compl <= 50) and trustworthy
    if prob_gate:
        gate = min(15, max(3, py_round(20 * prob)))
        score = min(score, gate)
        acc = min(acc, gate) if acc is not None else gate
        compl = 0
        for w in words:
            w["weak"], w["covered"] = True, False
            if w["pct"] is not None:
                w["pct"] = min(w["pct"], 12)
    if comp_gate:
        gate = max(3, py_round((compl or 0) * 0.35))
        score = min(score, gate)
        acc = min(acc, gate) if acc is not None else gate
        for w in words:
            w["weak"], w["covered"] = True, False
            if w["pct"] is not None:
                w["pct"] = min(w["pct"], 12)

    content_gate = bool(prob_gate or comp_gate)
    passed = (score or 0) >= PASS_LINE
    return {
        "verdict": "pass" if passed else "fail",
        "failReason": "content_mismatch" if content_gate else (None if passed else "content"),
        "contentGate": content_gate,
        "engine": "pronunciada-server",
        "score": score,
        "accuracyScore": acc,
        "completeness": compl,
        "fluencyScore": pct(res.fluency),
        "fluencyEvents": [],
        "words": words,
        "weakWords": [w["word"] for w in words if w["weak"]],
        "weakPhones": [{"word": w["word"], "ipa": p["ipa"], "pct": p["pct"]}
                       for w in words for p in w["phones"] if p["weak"]],
        "elapsedMs": elapsed_ms,
    }


def judge(audio_bytes: bytes, text: str) -> tuple[dict, float]:
    from pronunciada.audio import load_audio

    wav = load_audio(audio_bytes)          # 解码失败抛 ValueError
    duration = len(wav) / 16000.0
    if duration > MAX_SECONDS:
        raise ValueError(f"audio too long ({duration:.1f}s > {MAX_SECONDS}s)")
    snr = estimate_snr(wav)
    t0 = time.perf_counter()
    res = get_scorer().score((wav, 16000), text, strictness=0.5)
    return to_payload(res, int((time.perf_counter() - t0) * 1000), snr=snr), duration


def parse_multipart(body: bytes, ctype: str) -> tuple[dict, dict]:
    """内存版 multipart 解析（标准库 email 兜底 + pronunciada 同款解析优先）。
    全程只在内存，不用 cgi/临时文件。"""
    try:
        from pronunciada.server import parse_multipart as pm
        form, files = pm(body, ctype)
        return form, files
    except Exception:
        pass
    import email
    from email import policy
    msg = email.message_from_bytes(
        b"Content-Type: " + ctype.encode() + b"\r\nMIME-Version: 1.0\r\n\r\n" + body,
        policy=policy.default)
    form, files = {}, {}
    for part in msg.iter_attachments():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        payload = part.get_payload(decode=True) or b""
        if part.get_filename():
            files[name] = payload
        else:
            form[name] = payload.decode("utf-8", "replace")
    return form, files


def rate_check(ip: str) -> str | None:
    """返回 None=放行，否则返回拒绝原因。调用方须在结束时 rate_release。"""
    now = time.time()
    with _ip_lock:
        if _ip_inflight[ip] >= MAX_INFLIGHT_PER_IP:
            return "inflight"
        dq = _ip_minute[ip]
        while dq and now - dq[0] > 60:
            dq.popleft()
        if len(dq) >= RATE_PER_MIN:
            return "minute"
        day = _ip_day[ip]
        if now - day[1] > 86400:
            day[0], day[1] = 0, now
        if day[0] >= RATE_PER_DAY:
            return "day"
        dq.append(now)
        day[0] += 1
        _ip_inflight[ip] += 1
        return None


def rate_release(ip: str):
    with _ip_lock:
        if _ip_inflight[ip] > 0:
            _ip_inflight[ip] -= 1


def norm_text(t: str) -> str:
    return " ".join((t or "").strip().lower().split())


class Handler(BaseHTTPRequestHandler):
    server_version = "judge-server/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):     # 只打请求行，不打 body
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, status, obj, extra_headers=None):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _err(self, status, code, message, retryable, request_id=None, headers=None):
        self._send(status, {"requestId": request_id,
                            "error": {"code": code, "message": message,
                                      "retryable": retryable}}, headers)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/healthz":
            self._send(200, {"status": "ok"})
        elif path == "/readyz":
            if _ready.is_set():
                self._send(200, {"status": "ready"})
            else:
                self._err(503, "NOT_READY", "model loading", True)
        else:
            self._err(404, "NOT_FOUND", "not found", False)

    def do_POST(self):
        t_req = time.perf_counter()
        request_id = None
        ip = self.headers.get("X-Real-IP") or self.address_string()
        if self.path.split("?")[0] != "/v1/judge":
            self._err(404, "NOT_FOUND", "not found", False)
            return
        if REQUIRE_REFERER:
            ref = self.headers.get("Referer") or ""
            if not ref.startswith(ALLOWED_REFERER_PREFIX):
                self._err(403, "BAD_REFERER", "referer not allowed", False)
                return
        if not _ready.is_set():
            self._err(503, "NOT_READY", "model loading", True)
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            self._err(411, "MISSING_BODY", "missing body", False)
            return
        if length > MAX_BODY:
            self._err(413, "TOO_LARGE", "request body too large (>2MB)", False)
            return
        why = rate_check(ip)
        if why:
            self._err(429, "RATE_LIMITED", f"rate limited ({why})", True,
                      headers={"Retry-After": "5"})
            return
        body = bytearray(self.rfile.read(length))
        audio = None
        try:
            ctype = self.headers.get("Content-Type") or ""
            if not ctype.lower().startswith("multipart/form-data"):
                self._err(400, "BAD_CONTENT_TYPE", "multipart/form-data required", False)
                return
            try:
                form, files = parse_multipart(bytes(body), ctype)
            except Exception:
                self._err(400, "BAD_MULTIPART", "malformed multipart body", False)
                return
            request_id = (form.get("request_id") or "")[:64] or None
            lesson_id = (form.get("lesson_id") or "").strip()
            try:
                sentence_index = int(form.get("sentence_index"))
            except (TypeError, ValueError):
                sentence_index = -1
            sentences = _courses.get(lesson_id)
            if sentences is None:
                self._err(400, "UNKNOWN_LESSON", "unknown lesson_id", False, request_id)
                return
            if not (0 <= sentence_index < len(sentences)):
                self._err(400, "BAD_SENTENCE_INDEX", "sentence_index out of range",
                          False, request_id)
                return
            target = sentences[sentence_index]
            client_text = form.get("text")
            if client_text and norm_text(client_text) != norm_text(target):
                self._err(400, "TEXT_MISMATCH", "text does not match lesson sentence",
                          False, request_id)
                return
            audio = files.get("audio") or b""
            if not audio:
                self._err(400, "AUDIO_REQUIRED", "audio is required", False, request_id)
                return
            if not _score_slots.acquire(timeout=QUEUE_DEADLINE):
                self._err(503, "QUEUE_FULL", "judge queue full", True, request_id,
                          headers={"Retry-After": "2"})
                return
            try:
                out, duration = judge(bytes(audio), target)
            except ValueError as e:
                self._err(422, "JUDGE_FAILED", f"audio/scoring rejected: {e}",
                          False, request_id)
                return
            except Exception as e:  # noqa: BLE001
                self._err(500, "INTERNAL", f"{type(e).__name__}: {e}", True, request_id)
                return
            finally:
                _score_slots.release()
            out["requestId"] = request_id
            try:
                import pronunciada
                out["engineVersion"] = pronunciada.__version__
            except Exception:
                out["engineVersion"] = None
            total_ms = int((time.perf_counter() - t_req) * 1000)
            print(f"judge rid={request_id} lesson={lesson_id} idx={sentence_index} "
                  f"bytes={len(audio)} dur={duration:.2f} total={out['score']} "
                  f"verdict={out['verdict']} gate={out['contentGate']} "
                  f"judge_ms={out['elapsedMs']} total_ms={total_ms} ip={ip}",
                  file=sys.stderr, flush=True)
            self._send(200, out)
        finally:
            body = None                     # 判完即删：释放录音字节引用
            audio = None
            rate_release(ip)


def main():
    global _courses
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8793)
    ap.add_argument("--courses", default=os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "courses.json"))
    a = ap.parse_args()
    with open(a.courses, encoding="utf-8") as f:
        _courses = json.load(f)
    print(f"courses loaded: {len(_courses)} lessons", file=sys.stderr, flush=True)
    server = ThreadingHTTPServer((a.host, a.port), Handler)
    server.daemon_threads = True

    def _load():
        t0 = time.perf_counter()
        get_scorer()
        _ready.set()
        print(f"model ready in {time.perf_counter() - t0:.2f}s", file=sys.stderr, flush=True)

    threading.Thread(target=_load, daemon=True).start()
    print(f"judge server on http://{a.host}:{a.port} (POST /v1/judge)", file=sys.stderr, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
