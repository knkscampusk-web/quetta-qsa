// 인원관리 › 등록현황 › 시즌제로 (개강전 1단계)
//  · 접수·합격·장학 접수: 시즌제로 접수대장 (Apps Script which=zero)
//  · 등록·환불: 경영지원 일일명단(Supabase, 읽기 전용) — 수험번호로 접수대장의 전형·성별·장학을 붙임
//  · 이미 등록된 사람(접수대장 '1차(1월)분'에 기준일보다 앞선 날짜)은 오늘 결제가 또 와도 등록으로 세지 않음
//  · 전일값: QSA 에 저장한 날짜별 기록(quettaReg_rawlog/zero_YYYY-MM-DD)을 기준일 전까지 누적
//  · 시트 기입: 접수대장 등록일(zeroReg) / 2027Zero 입력칸 + 2027raw 줄 추가(zeroEnroll)
import { doc, getDoc, setDoc, getDocs, collection, query, orderBy, startAt, endAt, documentId }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SB_URL = "https://elqxailuuxkzddsujlmc.supabase.co";
const SB_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVscXhhaWx1dXhremRkc3VqbG1jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQ5MzM4OTcsImV4cCI6MjA5MDUwOTg5N30.qTip7cpCxRu2vk9-dGGbiyxjsRFc0UbwJMFziYxlljI";
const GS_URL = "https://script.google.com/macros/s/AKfycbyjRyYc9_f3eOh2iq73WZZTXEyeKjpFN0MEGE62ISABLzOQa4hDQk9Lw1pQM_u0AIZnmg/exec";
const GS_TOKEN = "quetta9f3k2xQ";
const GS_WRITE_TOKEN = "quettawrite7z9";

const RECEIPT_JH = ["우선선발 전형", "선착순 전형", "특별 전형", "유시험 전형"];
const PRE_JH = ["우선선발 전형", "선착순 전형", "수학만 전형", "특별 전형", "유시험 전형"];
const JANG = ["수100+기100", "수100+기50", "수100+독100", "수100", "수85", "수50", "수30", "수10"];
const RAWCOL = "quettaReg_rawlog", CFGCOL = "quettaReg_config", PFX = "zero_";
const DEF_TABS = { receiptTab: "접수등록대장", reportTab: "2027Zero", rawTab: "2027raw" };

const wn = (x) => String(x == null ? "" : x).replace(/\s/g, "");
const p2 = (n) => String(n).padStart(2, "0");
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function ymd(v, sy) {
  if (v == null || v === "") return "";
  const t = String(v).trim(); let m;
  if ((m = t.match(/^(\d{4})[-.\s/]+(\d{1,2})[-.\s/]+(\d{1,2})/))) return `${m[1]}-${p2(m[2])}-${p2(m[3])}`;
  if ((m = t.match(/^(\d{1,2})[/.](\d{1,2})$/))) return `${sy}-${p2(m[1])}-${p2(m[2])}`;
  return "";
}
function b64url(str) {
  const bytes = new TextEncoder().encode(str); let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// 경영지원 내역 → 시즌제로 여부·구분
function zeroTerm(t) {
  const s = String(t || "");
  if (/윈터/.test(s) || !/시즌\s*(제로|zero)|season\s*zero/i.test(s)) return null;
  const mk = s.match(/_\s*(선금|잔금|완납)/);
  return { kind: mk ? mk[1] : "", raw: s };
}
const refDate = (r) => r.processedDate || (r.processedAt ? ((d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`)(new Date(r.processedAt)) : "");

export async function mount(el, ctx) {
  const { db, profile } = ctx;
  let tabs = { ...DEF_TABS }, ledger = null, sb = null, R = null;

  el.innerHTML = `
    <section class="card">
      <div class="card-head dark"><h2>시즌제로 등록현황</h2><a href="#enroll" class="muted" style="color:rgba(255,255,255,.8);font-size:13px">← 다른 시즌</a></div>
      <div class="card-body">
        <div class="filters">
          <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center">기준일 <input class="input" type="date" data-date style="width:160px"></label>
          <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center">유시험 오늘 합격 <input class="input" type="number" min="0" data-hab style="width:80px" placeholder="0"></label>
          <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center">작성자 <input class="input" data-writer style="width:110px"></label>
          <button class="btn" type="button" data-act="run">등록 잡기</button>
          <button class="btn btn-line" type="button" data-act="tabs">시트 설정</button>
        </div>
        <p class="muted" data-msg style="font-size:13px;margin-top:var(--s3)"></p>
        <div data-tabs hidden style="margin-top:var(--s3)"></div>
      </div>
    </section>
    <div data-out></div>
    <style>
      .zr-tiles{ display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:var(--s3); margin-bottom:var(--s4); }
      .zr-tile{ background:rgba(255,255,255,.62); -webkit-backdrop-filter:blur(14px); backdrop-filter:blur(14px); border:1px solid rgba(255,255,255,.7); border-radius:16px; padding:16px 18px; box-shadow:0 1px 2px rgba(35,31,32,.05),0 10px 28px rgba(35,31,32,.07); }
      .zr-tile b{ display:block; font-size:28px; font-weight:800; color:#115E66; line-height:1.2; }
      .zr-tile span{ font-size:12px; color:var(--ink-3); }
      .zr-t td.neg{ color:var(--danger); } .zr-t tr.sum td{ font-weight:800; background:rgba(236,250,251,.9); }
      .zr-t th, .zr-t td{ text-align:center; }
      .zr-note{ font-size:12px; color:var(--ink-3); margin-top:var(--s2); white-space:pre-wrap; }
    </style>`;
  const $ = (q) => el.querySelector(q);
  const msg = (t, err = false) => { const m = $("[data-msg]"); m.textContent = t; m.style.color = err ? "var(--danger)" : ""; };
  const d0 = new Date(); $("[data-date]").value = `${d0.getFullYear()}-${p2(d0.getMonth() + 1)}-${p2(d0.getDate())}`;
  $("[data-writer]").value = profile.name || "";

  // ── 시트 설정(탭 이름) — 시트 ID 는 Apps Script(zero.gs)에 고정 ──
  try { const c = await getDoc(doc(db, CFGCOL, "zero_sheets")); if (c.exists()) tabs = { ...DEF_TABS, ...c.data() }; } catch (e) { /* 기본값 */ }
  function renderTabs() {
    const box = $("[data-tabs]");
    box.innerHTML = `<div class="filters">
      <label class="muted" style="font-size:13px">접수대장 탭 <input class="input" data-t="receiptTab" value="${esc(tabs.receiptTab)}" style="width:150px"></label>
      <label class="muted" style="font-size:13px">등록현황 탭 <input class="input" data-t="reportTab" value="${esc(tabs.reportTab)}" style="width:120px"></label>
      <label class="muted" style="font-size:13px">raw 탭 <input class="input" data-t="rawTab" value="${esc(tabs.rawTab)}" style="width:120px"></label>
      <button class="btn btn-sm" type="button" data-act="tabs-save">저장</button></div>
      <p class="zr-note">해마다 새 시트를 쓰면 탭 이름을 여기서 바꿉니다. 시트 자체(주소)는 Apps Script의 zero 파일에 적힌 시트만 열립니다.</p>`;
  }

  // ── 읽기 ──
  async function fetchLedger() {
    const url = `${GS_URL}?token=${encodeURIComponent(GS_TOKEN)}&which=zero&tab=${encodeURIComponent(tabs.receiptTab)}&_t=${Date.now()}`;
    const j = await (await fetch(url, { cache: "no-store" })).json();
    if (j.error) throw new Error("접수대장: " + j.error);
    return j.rows;
  }
  async function loadSb() {
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    const c = createClient(SB_URL, SB_ANON);
    const { data, error } = await c.from("quetta_state").select("data").eq("id", 1).single();
    if (error) throw error;
    return data?.data || {};
  }
  async function loadHistory(before) {
    const q = query(collection(db, RAWCOL), orderBy(documentId()), startAt(PFX), endAt(PFX + ""));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data()).filter((v) => v.date && v.date < before).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  // ── 집계 ──
  function compute(date, rows, st, hist) {
    const sy = +date.slice(0, 4);
    const h = (rows[0] || []).map(wn), ix = (n) => h.indexOf(wn(n));
    const I = { in: ix("접수현황입력일"), reg: ix("1차(1월)분"), jh: ix("전형방법"), sid: ix("수험번호"), sex: ix("성별"), jang: ix("장학여부") };
    const info = {}, warn = [];
    const rec = Object.fromEntries(RECEIPT_JH.map((j) => [j, 0]));
    const jangRec = Object.fromEntries(JANG.map((j) => [j, 0]));
    const jangOf = (v) => { const k = wn(v); return JANG.find((j) => wn(j) === k) || ""; };
    const unknownJh = new Set(), unknownJang = new Set();
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const sid = wn(row[I.sid]); if (!sid) continue;
      let jh = String(row[I.jh] || "").trim();
      if (/수학만/.test(jh)) jh = "수학만 전형";
      const jv = String(row[I.jang] || "").trim(), jl = jangOf(jv);
      if (jv && !jl) unknownJang.add(jv);
      info[sid] = { jh, sex: String(row[I.sex] || "").trim() === "남" ? "M" : "F", pre: ymd(row[I.reg], sy), jang: jl };
      if (ymd(row[I.in], sy) === date) {
        if (rec[jh] != null) rec[jh]++; else if (jh) unknownJh.add(jh);
        if (jl) jangRec[jl]++;
      }
    }
    // 일일명단
    const pays = Array.isArray(st.pays) ? st.pays : [], refunds = Array.isArray(st.refunds) ? st.refunds : [];
    const dateOf = (p) => p.uploadedDate || p.결제일자;
    const regs = pays.filter((p) => dateOf(p) === date && p.status !== "취소" && p.status !== "void" && zeroTerm(p.내역));
    const lump = new Set(regs.filter((p) => (zeroTerm(p.내역) || {}).kind === "완납" && p._conv !== true).map((p) => wn(p.수험번호)));
    const regList = regs.filter((p) => !((zeroTerm(p.내역) || {}).kind === "선금" && lump.has(wn(p.수험번호))))
      .map((p) => ({ sid: wn(p.수험번호), name: p.이름, term: p.내역, kind: p._conv === true ? "잔금" : (zeroTerm(p.내역) || {}).kind }));
    const seen = new Set();
    const refList = [
      ...pays.filter((p) => dateOf(p) === date && (p.환불금액 || 0) > 0 && zeroTerm(p.내역)).map((p) => ({ sid: wn(p.수험번호), name: p.이름, term: p.내역 })),
      ...refunds.filter((r) => refDate(r) === date && zeroTerm((r.removedTerms || []).join("/"))).map((r) => ({ sid: wn(r.수험번호), name: r.이름, term: (r.removedTerms || []).join("/") })),
    ].filter((r) => (seen.has(r.sid) ? false : (seen.add(r.sid), true)));
    const terms = [...new Set(pays.map((p) => String(p.내역 || "")).filter((t) => zeroTerm(t)))];

    const pre = Object.fromEntries(PRE_JH.map((j) => [j, { regM: 0, regF: 0, refM: 0, refF: 0 }]));
    const jang = Object.fromEntries(JANG.map((j) => [j, { reg: 0, ref: 0 }]));
    const noMatch = [], already = [];
    const bump = (sid, field) => {
      const f = info[sid]; if (!f) { noMatch.push(sid); return null; }
      if (!pre[f.jh]) { unknownJh.add(f.jh || "(빈 전형)"); return null; }
      pre[f.jh][field + f.sex]++; return f;
    };
    regList.forEach((x) => {
      if (x.kind === "잔금") return;                                  // 완납전환 — 등록 아님
      const f0 = info[x.sid];
      if (f0 && f0.pre && f0.pre < date) { already.push(`${x.sid}(${f0.pre.slice(5)} 등록)`); return; }
      const f = bump(x.sid, "reg"); if (f && f.jang) jang[f.jang].reg++;
    });
    refList.forEach((x) => { const f = bump(x.sid, "ref"); if (f && f.jang) jang[f.jang].ref++; });

    // 전일 누적 (저장된 날짜들)
    const prev = { rec: {}, hab: {}, pre: {}, jangRec: {}, jang: {} };
    for (const d of hist) {
      const v = d.data || {};
      for (const [k, n] of Object.entries(v.rec || {})) prev.rec[k] = (prev.rec[k] || 0) + n;
      for (const [k, n] of Object.entries(v.hab || {})) prev.hab[k] = (prev.hab[k] || 0) + n;
      for (const [k, o] of Object.entries(v.pre || {})) { const p = (prev.pre[k] ||= { M: 0, F: 0 }); p.M += o.regM - o.refM; p.F += o.regF - o.refF; }
      for (const [k, n] of Object.entries(v.jangRec || {})) prev.jangRec[k] = (prev.jangRec[k] || 0) + n;
      for (const [k, o] of Object.entries(v.jang || {})) prev.jang[k] = (prev.jang[k] || 0) + o.reg - o.ref;
    }
    const habToday = Math.max(0, parseInt($("[data-hab]").value, 10) || 0);
    const hab = Object.fromEntries(RECEIPT_JH.map((j) => [j, j === "유시험 전형" ? habToday : rec[j]]));
    if (unknownJh.size) warn.push(`표에 없는 전형: ${[...unknownJh].join(", ")}`);
    if (unknownJang.size) warn.push(`장학 구분을 못 맞춘 값: ${[...unknownJang].join(", ")} (2027Zero의 장학 구분 이름과 같아야 셉니다)`);
    return { date, rec, hab, pre, jangRec, jang, prev, noMatch, already, terms, regN: regList.length, refN: refList.length, warn, hist: hist.map((d) => d.date) };
  }

  // ── 그리기 ──
  function render() {
    const r = R, P = r.prev;
    const preTot = PRE_JH.reduce((a, j) => { const o = r.pre[j], p = P.pre[j] || { M: 0, F: 0 }; a.prev += p.M + p.F; a.reg += o.regM + o.regF; a.ref += o.refM + o.refF; return a; }, { prev: 0, reg: 0, ref: 0 });
    const recTot = RECEIPT_JH.reduce((a, j) => a + (P.rec[j] || 0) + r.rec[j], 0);
    const n = (v, neg) => (v ? `<td class="${neg ? "neg" : ""}">${neg ? "-" : ""}${v}</td>` : "<td></td>");
    $("[data-out]").innerHTML = `
      <div class="zr-tiles">
        <div class="zr-tile"><b>${preTot.reg}</b><span>오늘 등록</span></div>
        <div class="zr-tile"><b>${preTot.ref}</b><span>오늘 환불</span></div>
        <div class="zr-tile"><b>${preTot.prev + preTot.reg - preTot.ref}</b><span>개강전 등록 누계</span></div>
        <div class="zr-tile"><b>${recTot}</b><span>접수 누계</span></div>
      </div>
      <section class="card"><div class="card-head"><h2>접수현황</h2><span class="muted">${r.date}</span></div><div class="card-body"><div class="table-wrap"><table class="table zr-t">
        <thead><tr><th>전형</th><th>전일접수</th><th>접수</th><th>접수 계</th><th>전일합격</th><th>합격</th><th>합격 계</th></tr></thead>
        <tbody>${RECEIPT_JH.map((j) => { const pc = P.rec[j] || 0, ph = P.hab[j] || 0; return `<tr><td>${j}</td><td>${pc}</td>${n(r.rec[j])}<td><b>${pc + r.rec[j]}</b></td><td>${ph}</td>${n(r.hab[j])}<td><b>${ph + r.hab[j]}</b></td></tr>`; }).join("")}</tbody>
      </table></div><p class="zr-note">합격: 우선선발·선착순·특별은 접수 = 합격, 유시험은 위의 '유시험 오늘 합격' 값을 씁니다.</p></div></section>

      <section class="card"><div class="card-head"><h2>개강전 등록</h2></div><div class="card-body"><div class="table-wrap"><table class="table zr-t">
        <thead><tr><th>전형</th><th>전일등록</th><th>등록</th><th>환불</th><th>등록계</th><th>등록-남</th><th>환불-남</th><th>소계-남</th><th>등록-여</th><th>환불-여</th><th>소계-여</th></tr></thead>
        <tbody>${PRE_JH.map((j) => { const o = r.pre[j], p = P.pre[j] || { M: 0, F: 0 }; const sm = p.M + o.regM - o.refM, sf = p.F + o.regF - o.refF;
          return `<tr><td>${j}</td><td>${p.M + p.F}</td>${n(o.regM + o.regF)}${n(o.refM + o.refF, 1)}<td><b>${sm + sf}</b></td>${n(o.regM)}${n(o.refM, 1)}<td>${sm}</td>${n(o.regF)}${n(o.refF, 1)}<td>${sf}</td></tr>`; }).join("")}
          <tr class="sum"><td>소계</td><td>${preTot.prev}</td><td>${preTot.reg}</td><td>${preTot.ref ? "-" + preTot.ref : ""}</td><td>${preTot.prev + preTot.reg - preTot.ref}</td><td colspan="6"></td></tr></tbody>
      </table></div></div></section>

      <section class="card"><div class="card-head"><h2>장학생 현황</h2></div><div class="card-body"><div class="table-wrap"><table class="table zr-t">
        <thead><tr><th>구분</th><th>전일접수</th><th>접수</th><th>접수 계</th><th>전일등록</th><th>등록</th><th>환불</th><th>장학 계</th></tr></thead>
        <tbody>${JANG.map((j) => { const pr = P.jangRec[j] || 0, pj = P.jang[j] || 0, o = r.jang[j];
          return `<tr><td>${j}</td><td>${pr}</td>${n(r.jangRec[j])}<td>${pr + r.jangRec[j]}</td><td>${pj}</td>${n(o.reg)}${n(o.ref, 1)}<td><b>${pj + o.reg - o.ref}</b></td></tr>`; }).join("")}</tbody>
      </table></div></div></section>

      <section class="card"><div class="card-head"><h2>확인 · 기입</h2></div><div class="card-body">
        <p class="zr-note">일일명단 시즌제로 결제 ${r.regN}건 · 환불 ${r.refN}건${r.already.length ? `\n이미 등록된 사람이라 등록에서 뺀 건: ${r.already.join(", ")}` : ""}${r.noMatch.length ? `\n접수대장에 없는 수험번호: ${r.noMatch.join(", ")}` : ""}${r.warn.length ? "\n" + r.warn.join("\n") : ""}
전일값 근거(저장된 날짜): ${r.hist.length ? r.hist.map((d) => d.slice(5)).join(", ") : "없음 — 첫 저장일이면 정상"}
시즌제로로 잡힌 내역 이름: ${r.terms.length ? r.terms.join(" / ") : "없음 — 내역 이름이 다르면 알려주세요"}</p>
        <div class="toolbar" style="margin-top:var(--s3)">
          <button class="btn btn-line" type="button" data-act="reg-preview">접수대장 등록일 기입 미리보기</button>
          <button class="btn" type="button" data-act="report">2027Zero 기입 + 오늘 저장</button>
          <button class="btn btn-line" type="button" data-act="save">QSA에만 저장</button>
        </div>
        <div data-preview style="margin-top:var(--s3)"></div>
      </div></section>`;
  }

  // ── 저장(전일값용) ──
  async function saveDay() {
    const r = R;
    await setDoc(doc(db, RAWCOL, PFX + r.date), {
      date: r.date, season: "시즌제로", savedAt: Date.now(), writer: $("[data-writer]").value.trim(),
      data: { rec: r.rec, hab: r.hab, pre: r.pre, jangRec: r.jangRec, jang: r.jang },
    });
  }
  // 2027raw 19열
  function rawRows() {
    const r = R, P = r.prev, w = $("[data-writer]").value.trim(), out = [];
    for (const j of PRE_JH) {
      const o = r.pre[j], rc = r.rec[j] || 0, pc = P.rec[j] || 0;
      out.push([r.date, "개강전", j, "공통", "", "", rc, pc + rc, o.regM + o.regF, -(o.refM + o.refF) || "", r.hab[j] || "", o.regM || "", -o.refM || "", o.regF || "", -o.refF || "", w, "", "", ""]);
    }
    for (const j of JANG) {
      const o = r.jang[j];
      out.push([r.date, "장학", j, "", "", "", "", "", "", "", "", "", "", "", "", w, r.jangRec[j] || "", o.reg || "", -o.ref || ""]);
    }
    return out.map((x) => x.map((v) => (v === 0 ? "" : v)));
  }
  async function gsWrite(payload) {
    const url = `${GS_URL}?token=${encodeURIComponent(GS_TOKEN)}&p=${encodeURIComponent(b64url(JSON.stringify({ token: GS_WRITE_TOKEN, ...payload })))}&_t=${Date.now()}`;
    if (url.length > 7500) throw new Error("요청이 너무 깁니다. 건수를 나눠 주세요.");
    const t = await (await fetch(url)).text();
    let j; try { j = JSON.parse(t); } catch { throw new Error("응답이 JSON 이 아님: " + t.slice(0, 80)); }
    if (j.error) throw new Error(j.error);
    return j;
  }

  // 접수대장 등록일 기입 (미리보기 → 실행)
  async function regPreview() {
    const st = sb, date = R.date, sy = +date.slice(0, 4);
    const h = (ledger[0] || []).map(wn), ix = (n) => h.indexOf(wn(n));
    const cur = {};
    for (let i = 1; i < ledger.length; i++) { const row = ledger[i]; const s = wn(row[ix("수험번호")]); if (s && !cur[s]) cur[s] = { B: String(row[ix("1차(1월)분")] || "").trim(), C: String(row[ix("환불")] || "").trim() }; }
    const dateOf = (p) => p.uploadedDate || p.결제일자;
    const items = [];
    (st.pays || []).filter((p) => dateOf(p) === date && p.status !== "취소" && p.status !== "void" && zeroTerm(p.내역)).forEach((p) => {
      const sid = wn(p.수험번호), kind = p._conv === true ? "잔금" : (zeroTerm(p.내역) || {}).kind || "";
      const f = cur[sid];
      items.push({ sid, name: p.이름, kind, state: !kind ? "구분불명" : !f ? "접수대장에 없음" : kind === "잔금" ? "쓸 칸 없음" : f.B ? "건너뜀(이미 있음)" : "기입" });
    });
    const seen = new Set();
    [...(st.pays || []).filter((p) => dateOf(p) === date && (p.환불금액 || 0) > 0 && zeroTerm(p.내역)).map((p) => ({ sid: wn(p.수험번호), name: p.이름 })),
     ...(st.refunds || []).filter((r) => refDate(r) === date && zeroTerm((r.removedTerms || []).join("/"))).map((r) => ({ sid: wn(r.수험번호), name: r.이름 }))]
      .forEach((x) => { if (seen.has(x.sid)) return; seen.add(x.sid); const f = cur[x.sid]; items.push({ sid: x.sid, name: x.name, kind: "환불", state: !f ? "접수대장에 없음" : f.C ? "건너뜀(이미 있음)" : "기입" }); });
    const box = $("[data-preview]");
    if (!items.length) { box.innerHTML = '<p class="zr-note">기입할 결제·환불이 없습니다.</p>'; return; }
    box.innerHTML = `<div class="table-wrap"><table class="table zr-t"><thead><tr><th>수험번호</th><th>이름</th><th>구분</th><th>쓸 칸</th><th>상태</th></tr></thead><tbody>
      ${items.map((x) => `<tr><td>${esc(x.sid)}</td><td>${esc(x.name || "")}</td><td>${esc(x.kind || "?")}</td><td>${x.kind === "환불" ? "환불 + 등록의사X" : "1차(1월)분"}</td><td>${esc(x.state)}</td></tr>`).join("")}
      </tbody></table></div><div class="toolbar" style="margin-top:var(--s3)"><button class="btn" type="button" data-act="reg-run">'기입' 상태만 접수대장에 쓰기</button></div>`;
    box._items = items;
  }
  async function regRun() {
    const items = ($("[data-preview]")._items || []).filter((x) => x.state === "기입");
    if (!items.length) return msg("쓸 항목이 없습니다.");
    const [wy, wm, wd] = R.date.split("-").map(Number);
    const by = {}; items.forEach((x) => (by[x.kind] ||= []).push(x.sid));
    const res = [];
    for (const [kind, sids] of Object.entries(by)) {
      for (let i = 0; i < sids.length; i += 120) {
        const j = await gsWrite({ action: "zeroReg", kind, wy, wm, wd, tab: tabs.receiptTab, sids: sids.slice(i, i + 120) });
        res.push(`${kind} ${j.written.length}건 기입${j.skipped.length ? ` · 건너뜀 ${j.skipped.length}` : ""}${j.notFound.length ? ` · 없음 ${j.notFound.length}` : ""}`);
      }
    }
    msg("접수대장 기입 완료: " + res.join(" / "));
    ledger = null;
  }

  async function run() {
    const date = $("[data-date]").value;
    if (!date) return msg("기준일을 고르세요.", true);
    msg("접수대장·일일명단·전일 기록 불러오는 중…");
    try {
      [ledger, sb] = await Promise.all([ledger || fetchLedger(), loadSb()]);
      const hist = await loadHistory(date);
      R = compute(date, ledger, sb, hist);
      render();
      msg(`집계 완료 · 접수대장 ${ledger.length - 1}행 · 전일값은 저장된 ${hist.length}일 누적`);
    } catch (e) { console.error(e); msg(e.message || String(e), true); }
  }

  el.addEventListener("click", async (ev) => {
    const a = ev.target.closest("[data-act]")?.dataset.act; if (!a) return;
    try {
      if (a === "run") { ledger = null; await run(); }
      if (a === "tabs") { const b = $("[data-tabs]"); b.hidden = !b.hidden; if (!b.hidden) renderTabs(); }
      if (a === "tabs-save") {
        el.querySelectorAll("[data-t]").forEach((i) => { tabs[i.dataset.t] = i.value.trim() || DEF_TABS[i.dataset.t]; });
        await setDoc(doc(db, CFGCOL, "zero_sheets"), { ...tabs, updatedBy: profile.email, updatedAt: Date.now() });
        msg("탭 이름을 저장했습니다."); $("[data-tabs]").hidden = true; ledger = null;
      }
      if (!R && ["reg-preview", "reg-run", "report", "save"].includes(a)) return msg("먼저 '등록 잡기'를 누르세요.", true);
      if (a === "reg-preview") await regPreview();
      if (a === "reg-run") { if (confirm("미리보기의 '기입' 상태 항목을 접수대장에 씁니다. 진행할까요?")) await regRun(); }
      if (a === "save") { await saveDay(); msg(`${R.date} 집계를 QSA에 저장했습니다(전일값 계산용). 시트에는 쓰지 않았습니다.`); }
      if (a === "report") {
        if (!confirm(`${R.date} 집계를 ${tabs.reportTab} 시트에 기입하고 ${tabs.rawTab}에 오늘 줄을 추가합니다.\n같은 날짜를 두 번 기입하면 막힙니다. 진행할까요?`)) return;
        msg("시트에 기입하는 중…");
        const j = await gsWrite({
          action: "zeroEnroll", date: R.date, tab: tabs.reportTab, rawTab: tabs.rawTab,
          receipt: RECEIPT_JH.map((jh) => ({ jh, jubsu: R.rec[jh], hab: jh === "유시험 전형" ? R.hab[jh] : undefined })),
          pre: PRE_JH.map((jh) => ({ jh, ...R.pre[jh] })),
          jang: JANG.map((label) => ({ label, jubsu: R.jangRec[label], reg: R.jang[label].reg, ref: R.jang[label].ref })),
          raw: rawRows(),
        });
        await saveDay();
        msg(`기입 완료 · ${j.sheet} (접수 ${j.done.receipt.length} · 개강전 ${j.done.pre.length} · 장학 ${j.done.jang.length}행) · ${j.rawTab} ${j.rawRows}줄 추가 · QSA 저장${j.missing.length ? ` · 못 찾은 행: ${j.missing.join(", ")}` : ""}`, !!j.missing.length);
      }
    } catch (e) { console.error(e); msg(e.message || String(e), true); }
  });
}
