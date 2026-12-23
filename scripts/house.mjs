// 국토교통부 빌라(연립·다세대)·단독/다가구 매매 실거래가 → data/house.json
// config.json 의 "house" 에 적은 지역 코드만 받아요. 예: "house": ["11215"]
// 공공데이터포털에서 아래 두 자료를 각각 활용신청해야 해요 (인증키는 아파트와 같은 키).
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { baseDong, ROOT } from './config.mjs';

const KINDS = [
  { id: 'rh', label: '연립다세대 매매 실거래가 자료', apis: process.env.RH_API ? [process.env.RH_API] : [ // 되는 주소를 자동으로 골라 써요
    'https://apis.data.go.kr/1613000/RTMSDataSvcRHTrade2/getRTMSDataSvcRHTrade2',
    'https://apis.data.go.kr/1613000/RTMSDataSvcRHTrade2/getRTMSDataSvcRHTrade',
  ] },
  { id: 'sh', label: '단독/다가구 매매 실거래가 자료', apis: [process.env.SH_API || 'https://apis.data.go.kr/1613000/RTMSDataSvcSHTrade/getRTMSDataSvcSHTrade'] },
];
const MONTHS = 37;        // 약 3년
const CACHE_AFTER = 12;   // 1년보다 오래된 달은 data/cache 에 보관 (해제 신고가 늦게 올라오는 것 대비)
const pad = n => String(n).padStart(2, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1].trim() : ''; };
const num = v => +String(v || '').replace(/,/g, '') || 0;

function months() {
  const now = new Date(Date.now() + 9 * 3600e3);
  return Array.from({ length: MONTHS }, (_, i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}`; });
}

async function fetchMonth(KEY, kind, lawd, ym) {
  for (;;) {
    try { const r = await fetchMonth1(KEY, kind, lawd, ym); kind.ok = true; return r; }
    catch (e) {
      if (kind.ok || kind.apis.length < 2) throw e;
      console.log(`${kind.apis[0].split('/').slice(4).join('/')} 는 안 돼서 다음 주소로 해 봐요. ${e.message}`);
      kind.apis.shift();
    }
  }
}
async function fetchMonth1(KEY, kind, lawd, ym) {
  const items = [];
  for (let page = 1; page < 30; page++) {
    const url = `${kind.apis[0]}?serviceKey=${encodeURIComponent(KEY)}&LAWD_CD=${lawd}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=${page}`;
    let xml = '', status = 0;
    for (let t = 0; t < 4; t++) {
      try { const r = await fetch(url); status = r.status; xml = await r.text(); if ((r.ok && xml.includes('<resultCode>')) || status === 401 || status === 403) break; } catch (e) { status = 0; xml = e.message; }
      await sleep(1500 * (t + 1));
    }
    const code = tag(xml, 'resultCode') || tag(xml, 'returnReasonCode');
    if (code !== '000' && code !== '00') {
      const denied = code === '20' || code === '30' || status === 401 || status === 403;
      throw new Error(`${lawd} ${ym}: ${denied ? `인증키가 이 주소에서 거절됐어요. API 주소가 바뀌었는지, 활용신청이 승인됐는지 확인해 주세요 (응답 ${status} ${code})` : tag(xml, 'resultMsg') || tag(xml, 'returnAuthMsg') || `응답 ${status} ${xml.slice(0, 200)}`}`);
    }
    const parts = xml.split('<item>').slice(1);
    if (parts.length && !kind.shown) { kind.shown = true; console.log(`${kind.label} 항목:`, kind.apis[0].split('/').slice(4).join('/'), [...new Set([...parts[0].matchAll(/<([A-Za-z]+)[ />]/g)].map(m => m[1]))].join(', ')); }
    for (const p of parts) {
      const villa = kind.id === 'rh';
      items.push({
        date: `${tag(p, 'dealYear')}-${pad(tag(p, 'dealMonth'))}-${pad(tag(p, 'dealDay'))}`,
        dong: tag(p, 'umdNm'), jibun: tag(p, 'jibun'), name: villa ? tag(p, 'mhouseNm') : '', type: tag(p, 'houseType'),
        floor: villa ? tag(p, 'floor') : '', area: num(tag(p, villa ? 'excluUseAr' : 'totalFloorAr')), land: num(tag(p, villa ? 'landAr' : 'plottageAr')),
        price: num(tag(p, 'dealAmount')), year: num(tag(p, 'buildYear')),
        direct: tag(p, 'dealingGbn') === '직거래', cancelled: tag(p, 'cdealType') === 'O',
      });
    }
    if (page * 1000 >= num(tag(xml, 'totalCount'))) break;
  }
  return items;
}

export async function runHouse(cfg, KEY) {
  const DATA = new URL('data/', ROOT), CACHE = new URL('cache/', DATA), OUT = new URL('house.json', DATA);
  mkdirSync(CACHE, { recursive: true });
  const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')).items : [];
  let items = [], got = 0;
  for (const [k, kind] of KINDS.entries()) {
    const rows = [];
    try {
      for (const r of cfg.house) for (const [i, ym] of months().entries()) {
        const cf = new URL(`${kind.id}_${r.code}_${ym}.json`, CACHE);
        let list;
        if (i >= CACHE_AFTER && existsSync(cf)) list = JSON.parse(readFileSync(cf, 'utf8'));
        else { list = await fetchMonth(KEY, kind, r.code, ym); if (i >= CACHE_AFTER) writeFileSync(cf, JSON.stringify(list)); await sleep(100); }
        for (const x of list) {
          if (!x.price || !/^\d{4}-\d\d-\d\d$/.test(x.date)) continue;
          // [날짜, 0빌라/1단독·다가구, 동, 지번, 건물이름, 유형, 층, 면적㎡(전용/연면적), 대지㎡, 금액(만원), 건축년도, 표시(1직거래 2해제)]
          rows.push([x.date, k, baseDong(x.dong), x.jibun, x.name, x.type, x.floor, x.area, x.land, x.price, x.year, (x.direct ? 1 : 0) + (x.cancelled ? 2 : 0)]);
        }
      }
      items.push(...rows); got++;
      console.log(`${kind.label}: ${rows.length}건`);
    } catch (e) {
      // 한쪽을 못 받으면 그쪽은 지난번 자료를 그대로 둬요
      console.log(`::warning::'국토교통부_${kind.label}'를 받지 못했어요. ${e.message}`);
      items.push(...old.filter(x => x[1] === k));
    }
  }
  if (!got) return;
  items.sort((a, b) => b[0].localeCompare(a[0]));
  writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), items }));
}
