// Pen model for the GNSS-seconds budget (plan 3.2.1, D15 revised). Analytic, PROVISIONAL: every constant is a [Д] to be replaced by bench numbers.
// Animal position uniform in a circular pen of diameter D; d = distance to the border; zone bands follow track_policy.h.
// Run: node esp/tools/gnss-budget-model.mjs   (prints markdown tables)
const SPECIES = { cow: { refill: 9900, deep: 600 }, sheep: { refill: 16200, deep: 300 } };
const START = { hot: 22.5, cold: 45 };          // s of receiver power per session (hot ~ measured in the sim; cold = 2x, assumption)
const STILL = 0.7;                              // share of APPROACH time the animal stands still (period doubles to <=240 s), assumption
const CELL_MAH = 3500, SLEEP_MA = 0.35, GNSS_MA = 31, TX_MAH_DAY = 4.41, V_PLAN = 1.0;   // m/s, walking animal (plan v_plan)
const frac = (R, d) => { const x = Math.max(0, Math.min(R, d)); return 1 - ((R - x) / R) ** 2; };   // P(distance to border <= x)
function row(D, sp, mode) {
  const R = D / 2, s = SPECIES[sp], S = START[mode];
  const pTrack = frac(R, 30), pApp = frac(R, 160) - pTrack, pDeep = 1 - frac(R, 160);
  const appPeriod = (d) => Math.min(120, Math.max(20, d - 40));
  // mean APPROACH period over d in (30,160] weighted by the uniform-position density 2(R-d)/R^2
  let w = 0, acc = 0; for (let d = 31; d <= Math.min(160, R); d++) { const dens = 2 * (R - d) / (R * R); w += dens; acc += dens * (S / appPeriod(d)) * (1 - STILL * (1 - 1 / 2)); }
  const dutyApp = w > 0 ? acc / w : 0;
  const demandDuty = pTrack * 1 + pApp * dutyApp + pDeep * (S / s.deep);
  const demand = demandDuty * 86400, used = Math.min(demand, s.refill), empty = demand > s.refill;
  const pace = s.refill / 86400, paced = S / pace;
  const mAh = SLEEP_MA * 24 + used * GNSS_MA / 3600 + TX_MAH_DAY;
  return { D, sp, mode, demand: Math.round(demand), used: Math.round(used), empty, paced: Math.round(paced), mAh: +mAh.toFixed(1), days: +(CELL_MAH / mAh).toFixed(1) };
}
console.log('| pen D, m | species | start | demand s/day | GNSS s/day (cap = refill) | budget | session period when empty, s | mAh/day | days on 3500 mAh |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const D of [200, 500, 1000, 2000]) for (const sp of ['cow', 'sheep']) for (const m of ['hot', 'cold']) {
  const r = row(D, sp, m);
  console.log(`| ${D} | ${sp} | ${m} | ${r.demand} | ${r.used} | ${r.empty ? 'empties' : 'holds'} | ${r.empty ? r.paced : '-'} | ${r.mAh} | ${r.days} |`);
}

console.log('\nDEEP only (animal stays deeper than 160 m from the border): cow ' + Math.round(86400 * 22.5 / 600) + ' s/day hot, sheep ' + Math.round(86400 * 22.5 / 300) + ' s/day hot - both below the refill, the budget holds.');
console.log('Worst case of a walking animal (' + V_PLAN + ' m/s) in a pen where the budget is empty: the paced period is cow ~196 s hot / ~393 s cold, sheep ~120 s / ~240 s, so the first signal can come up to about that many metres late (about 200 m at 1 m/s, hot start).');
