// B 引擎标定参数（SpeechOcean762 test 集儿童子集全量标定产出，勿手改；
// 重标定跑 proactivity/judge-route-sprint-2026-12-25/work/calib_b_decode.py + calib_b_scan.py）
// version: b-calib-20261225
// 标定集 = SpeechOcean762 test 集 age<18 共 1280 条（解码缓存 calib-so762-sgs.json）；
// 冻结电池（battery-v3-results.json）未参与选参，只作验收。
// 选参口径：错配（以 4 条固定干扰文本为目标）最终漏过取全网格最小（1/5120 对，
//   为 acc=3 严重误读录音的解码蘑菇化个案，详见 B 工程移植报告），其下正样本
//   （人评 accuracy>=7，n=1189）最终通过率最高、灰区率次低：
//   直接过 1066 + 灰区边距放行 19 = 1085/1189（91.3%），灰区率 6.1%。
// 低分发音差组（acc<=4）按 l 2026-12-25 定不作调参目标（发音层不加），仅报告：
//   该组 14/38 通过（内容读对、错在发音质量者 SG 拦不住，属已知口径缺口）。
const B_CALIB_DATA = {
  tau: 0.575,      // SG <= tau 且 argmin==本句 → 直接过
  grayHi: 0.65,    // tau < SG <= grayHi 且 argmin==本句 → 灰区（首犯重录、再犯边距裁决）
  margin: 0.15,    // 灰区再犯放行线：次小 SG − 本句 SG >= margin 才过
  wordHit: 0.5,    // 逐词覆盖线：词级半全局 NED <= wordHit 记 covered（沿用离线链口径）
};
if (typeof module !== 'undefined' && module.exports) module.exports = B_CALIB_DATA;
else window.B_CALIB = B_CALIB_DATA;
