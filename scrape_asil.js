/**
 * scrape_asil.js
 * asil.kr에서 2027+2028년 전국 아파트 입주물량 데이터를 가져와
 * asil_2027_raw.csv + apt_list.txt / apt_list_2028.txt 갱신
 */
const https = require('https');
const fs    = require('fs');
const path  = require('path');

// 링크의 지역 필터와 같은 지역명
const REGIONS = ['서울','경기','인천','강원','충북','충남','대전','경북','경남','대구','부산','울산','전북','전남','광주','제주','세종'];
const GWANGJU_GU = ['동구','서구','남구','북구','광산구'];

// asil이 주소를 비워서 주는 단지의 주소 보완
const ADDR_FALLBACK = {
  '김제검산예다음':             '전북 김제시',
  '성남금토A4 신혼희망타운':    '경기 성남시 수정구 금토동',
  '세종5-1양우내안애아스펜':    '세종',
};

// asil이 같은 단지를 이름만 다르게 두 번 주는 경우 제외할 쪽 (전주인후마루힐센트럴과 동일 단지)
const DUPLICATES = new Set(['전주인후동마루힐센트럴']);

// asil은 광주·전남을 "전남광주"로 합쳐서 주므로 광주 5개 구는 "광주", 나머지는 "전남"으로 되돌린다
function normalizeAddr(rawAddr, name) {
  const addr = (rawAddr || '').trim() || ADDR_FALLBACK[name] || '';
  const [sido, ...rest] = addr.split(/\s+/);
  if (sido === '전남광주') {
    return [GWANGJU_GU.includes(rest[0]) ? '광주' : '전남', ...rest].join(' ');
  }
  return addr.replace(/^세종시/, '세종');
}

function get(url) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: 'asil.kr',
      path: url,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://asil.kr/app/household.jsp',
        'Accept': 'application/json, text/plain, */*',
      }
    };
    const req = https.request(opts, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', reject);
    req.end();
  });
}

// 지역코드는 행정구역 개편 때 바뀌므로(강원 42→51, 전북 45→52, 광주 29·전남 46→12)
// 코드별로 나누지 않고 area를 비워 전국을 한 번에 조회한다
async function fetchAllForYear(year) {
  const qs = new URLSearchParams({
    area: '',
    order: 'movein_yyyymm',
    orderby: 'asc',
    sY: String(year), sM: '1',
    eY: String(year), eM: '12',
  });
  const res = await get(`/app/data/data_movein.jsp?${qs}`);
  if (res.status !== 200) throw new Error(`${year}년 HTTP ${res.status}`);
  const json = JSON.parse(res.data);
  const list = Array.isArray(json) ? json : (json.list || json.data || []);

  const seen = new Set();
  const rows = list.map(item => {
    const name = (item.name || '').trim();
    const addr = normalizeAddr(item.addr, name);
    return {
      region: addr.split(' ')[0],
      addr, name,
      movein:    (item.movein || '').trim(),
      household: String(item.household || '0').replace(/[^0-9]/g, ''),
    };
  }).filter(r => {
    const key = `${r.name}|${r.movein}`;
    if (!r.name || !r.movein || DUPLICATES.has(r.name) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => a.movein.localeCompare(b.movein, 'ko'));

  for (const region of REGIONS) {
    console.log(`  [${year}] ${region}: ${rows.filter(r => r.region === region).length}개`);
  }
  for (const r of rows.filter(r => !REGIONS.includes(r.region))) {
    console.warn(`::warning::[${year}] 지역을 알 수 없는 단지: ${r.name} (주소: "${r.addr}")`);
  }
  return rows;
}

// 기존에 있던 지역이 통째로 사라지거나 건수가 급감하면 저장하지 않고 중단한다
function assertNoLoss(year, rows, filename) {
  const file = path.join(__dirname, filename);
  if (!fs.existsSync(file)) return;
  const old = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => (l.split('|')[1] || '').split(' ')[0]);
  const lost = REGIONS.filter(g => old.filter(o => o === g).length >= 3 && !rows.some(r => r.region === g));
  if (lost.length || rows.length < old.length * 0.8) {
    throw new Error(`${year}년 데이터 누락 의심 (기존 ${old.length}개 → ${rows.length}개, 사라진 지역: ${lost.join(', ') || '없음'}) - 기존 데이터 유지`);
  }
}

async function main() {
  console.log('asil.kr 2027+2028년 전국 입주물량 수집 중...');

  // 2027 수집 → apt_list.txt
  const data2027 = await fetchAllForYear(2027);
  assertNoLoss(2027, data2027, 'apt_list.txt');
  const csv2027 = ['"region","addr","name","movein","movein_ym","household"'];
  for (const r of data2027) {
    const ym = r.movein.replace(/[^0-9]/g, '').padEnd(6, '0');
    csv2027.push(`"${r.region}","${r.addr}","${r.name}","${r.movein}","${ym}","${r.household}"`);
  }
  fs.writeFileSync(path.join(__dirname, 'asil_2027_raw.csv'), csv2027.join('\n'), 'utf8');
  fs.writeFileSync(path.join(__dirname, 'apt_list.txt'),
    data2027.map(r => `${r.name}|${r.addr}|${r.movein}|${r.household}`).join('\n') + '\n', 'utf8');
  console.log(`✅ 2027: ${data2027.length}개 저장`);

  // 2028 수집 → apt_list_2028.txt
  const data2028 = await fetchAllForYear(2028);
  assertNoLoss(2028, data2028, 'apt_list_2028.txt');
  const csv2028 = ['"region","addr","name","movein","movein_ym","household"'];
  for (const r of data2028) {
    const ym = r.movein.replace(/[^0-9]/g, '').padEnd(6, '0');
    csv2028.push(`"${r.region}","${r.addr}","${r.name}","${r.movein}","${ym}","${r.household}"`);
  }
  fs.writeFileSync(path.join(__dirname, 'asil_2028_raw.csv'), csv2028.join('\n'), 'utf8');
  fs.writeFileSync(path.join(__dirname, 'apt_list_2028.txt'),
    data2028.map(r => `${r.name}|${r.addr}|${r.movein}|${r.household}`).join('\n') + '\n', 'utf8');
  console.log(`✅ 2028: ${data2028.length}개 저장`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
