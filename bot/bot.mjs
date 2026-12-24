// Saatlik sinyal ve SANAL islem kaydi. Gercek emir gondermez.
import {readFileSync, writeFileSync, existsSync, appendFileSync} from 'node:fs';
const MOD = JSON.parse(readFileSync(new URL('./model.json', import.meta.url)));
const CIKTI = process.argv[2] || '.';
const STOP = .03, HEDEF = .06, SURE = 72, KOM = .001, SAAT = 3600;

async function getir(u) {
  const r = await fetch(u, {signal: AbortSignal.timeout(20000)});
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + u);
  return r.json();
}
const sirala = m => [...new Map(m.map(x => [x.t, x])).values()].sort((a, b) => a.t - b.t);
// Model Bitstamp verisiyle egitildi; once ayni kaynak denenir.
async function bitstamp(c, adet) {
  let m = [], son = '';
  while (m.length < adet) {
    const d = (await getir(`https://www.bitstamp.net/api/v2/ohlc/${c.toLowerCase()}usd/?step=3600&limit=1000${son}`)).data.ohlc;
    const x = d.map(k => ({t: +k.timestamp, o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume}));
    if (!x.length) break;
    m = sirala(x.concat(m));
    const yeniSon = `&end=${m[0].t - SAAT}`;
    if (yeniSon === son) break;
    son = yeniSon;
  }
  return m;
}
async function coinbase(c, adet) {
  let m = [], son = Math.floor(Date.now() / 1000);
  while (m.length < adet) {
    const bas = son - 300 * SAAT;
    const d = await getir(`https://api.exchange.coinbase.com/products/${c}-USD/candles?granularity=3600&start=${new Date(bas * 1000).toISOString()}&end=${new Date(son * 1000).toISOString()}`);
    if (!d.length) break;
    m = sirala(d.map(k => ({t: k[0], l: k[1], h: k[2], o: k[3], c: k[4], v: k[5]})).concat(m));
    son = bas - SAAT;
    await new Promise(z => setTimeout(z, 200));
  }
  return m;
}
async function veri(c, adet) {
  for (const [ad, f] of [['Bitstamp', bitstamp], ['Coinbase', coinbase]]) {
    try {
      const m = await f(c, adet);
      const taze = m.length && Date.now() / 1000 - m.at(-1).t < 3 * SAAT;
      if (m.length >= Math.min(adet, 2500) && taze) return {m, kaynak: ad};
      console.log(c, ad, 'eksik veya eski veri', m.length);
    } catch (e) { console.log(c, ad, e.message); }
  }
  throw new Error(c + ' icin veri alinamadi');
}

function ozellik(m) {
  const n = m.length, c = m.map(x => x.c);
  const ort = (a, w) => a.slice(n - w).reduce((t, x) => t + x, 0) / w;
  const ema = s => { const k = 1 - 2 / (s + 1); let a = 0, b = 0; for (const x of c) { a = x + k * a; b = 1 + k * b; } return a / b; };
  const art = c.map((x, i) => i ? Math.max(x - c[i - 1], 0) : 0), mut = c.map((x, i) => i ? Math.abs(x - c[i - 1]) : 0);
  const tr = m.map(x => (x.h - x.l) / x.c), v = m.map(x => x.v), atr = ort(tr, 24);
  return [...[1, 4, 24, 72, 168].map(k => c[n - 1] / c[n - 1 - k] - 1), ...[24, 200, 1000].map(s => c[n - 1] / ema(s) - 1),
    ort(art, 14) / ort(mut, 14), atr, atr / ort(tr, 720), v[n - 1] / ort(v, 168)];
}
function olasilik(M, F) {
  let s = M.b;
  for (const t of M.t) { let k = 0; while (t[k].length > 1) k = F[t[k][0]] <= t[k][1] ? t[k][2] : t[k][3]; s += t[k][0]; }
  return 1 / (1 + Math.exp(-s));
}

const simdi = Math.floor(Date.now() / 1000);
const {m, kaynak} = await veri('BTC', 3000);
const kapali = m.filter(x => x.t + SAAT <= simdi);
const fiyat = m.at(-1).c;                       // calisma anindaki fiyat
const F = ozellik(kapali.slice(-3000));
const q = {long: olasilik(MOD.long, F), short: olasilik(MOD.short, F)};
const a = q.long - MOD.long.esik, b = q.short - MOD.short.esik;
const sinyal = a >= 0 || b >= 0 ? (a >= b ? 'LONG' : 'SHORT') : 'BEKLE';

const yol = CIKTI + '/durum.json';
const eski = existsSync(yol) ? JSON.parse(readFileSync(yol)) : null;
const kasa = eski?.kasa ?? {bakiye: 10000, poz: null, islemler: [], toplam: 0, kazanan: 0, bas: simdi, tepe: 10000, dd: 0, brutKar: 0, brutZarar: 0, sonMum: 0};

function kapat(fiyatC, neden, zaman) {
  const p = kasa.poz, y = p.yon === 'LONG' ? 1 : -1;
  const kar = kasa.bakiye * (y * (fiyatC / p.giris - 1) - KOM * (1 + fiyatC / p.giris));
  kasa.bakiye += kar; kasa.toplam++;
  if (kar > 0) { kasa.kazanan++; kasa.brutKar += kar; } else kasa.brutZarar -= kar;
  kasa.tepe = Math.max(kasa.tepe, kasa.bakiye);
  kasa.dd = Math.max(kasa.dd, 1 - kasa.bakiye / kasa.tepe);
  kasa.islemler.unshift({zaman, yon: p.yon, giris: p.giris, cikis: fiyatC, kar, neden});
  kasa.islemler.length = Math.min(kasa.islemler.length, 200);
  kasa.poz = null;
}
// Acik pozisyon: kacirilan saatler de sirayla kontrol edilir.
const acik = kasa.poz;
for (const k of m) {
  const p = kasa.poz;
  if (!p || k.t + SAAT <= p.zaman || k.t <= kasa.sonMum) continue;
  const y = p.yon === 'LONG' ? 1 : -1, zarar = p.giris * (1 - y * STOP), kar = p.giris * (1 + y * HEDEF);
  const girisMumu = k.t <= p.zaman;             // bu mumda yalniz zarar kes (temkinli)
  if (y > 0 ? k.l <= zarar : k.h >= zarar) kapat(y > 0 ? Math.min(zarar, girisMumu ? zarar : k.o) : Math.max(zarar, girisMumu ? zarar : k.o), 'zarar kes', k.t);
  else if (!girisMumu && (y > 0 ? k.h >= kar : k.l <= kar)) kapat(kar, 'kar al', k.t);
  else if (k.t + SAAT >= p.zaman + SURE * SAAT) kapat(k.c, 'sure doldu', k.t);
}
if (kapali.length) kasa.sonMum = kapali.at(-1).t;
// Yeni giris: o anki fiyattan; ayni calismada kapanan pozisyonun ardindan acilmaz.
const sonMumT = kapali.at(-1).t;
if (!kasa.poz && !acik && sinyal !== 'BEKLE' && simdi - (sonMumT + SAAT) < 45 * 60) kasa.poz = {yon: sinyal, giris: fiyat, zaman: simdi};

const kisa = x => x.slice(-500).map(k => [k.t, k.o, k.h, k.l, k.c, Math.round(k.v * 100) / 100]);
const mumlar = {BTC: kisa(m)};
for (const c of ['ETH', 'SOL']) {
  try { mumlar[c] = kisa((await veri(c, 500)).m); } catch (e) { console.log(e.message); }
}
writeFileSync(yol, JSON.stringify({guncelleme: simdi, kaynak, fiyat, sonMum: sonMumT, ...q, F, sinyal, kasa, mumlar}));
const csv = CIKTI + '/kayit.csv';
if (!existsSync(csv)) writeFileSync(csv, 'zaman_utc,kaynak,fiyat,p_long,p_short,sinyal,pozisyon,bakiye\n');
appendFileSync(csv, [new Date(simdi * 1000).toISOString(), kaynak, fiyat, q.long.toFixed(4), q.short.toFixed(4), sinyal, kasa.poz?.yon ?? '', kasa.bakiye.toFixed(2)].join(',') + '\n');
console.log(kaynak, fiyat, q, sinyal, 'pozisyon', kasa.poz?.yon ?? 'yok');
