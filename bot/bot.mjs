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
const BASLANGIC = 1000;
const yeniKasa = () => ({bakiye: BASLANGIC, baslangic: BASLANGIC, poz: null, islemler: [], toplam: 0, kazanan: 0, bas: simdi, tepe: BASLANGIC, dd: 0, brutKar: 0, brutZarar: 0, sonMum: 0});
// Eski 10000'lik hesaptan 1000'e gecis: acik pozisyon korunur.
const kasa = eski?.kasa?.baslangic === BASLANGIC ? eski.kasa : {...yeniKasa(), poz: eski?.kasa?.poz ?? null, sonMum: eski?.kasa?.sonMum ?? 0};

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

// ---------- ANLIK demo: 1 dakikalik kurallar (btc_bot.py ile ayni) ----------
async function dakika(c, adet) {
  let m = [], son = '';
  try {
    while (m.length < adet) {
      const d = (await getir(`https://www.bitstamp.net/api/v2/ohlc/${c.toLowerCase()}usd/?step=60&limit=1000${son}`)).data.ohlc;
      if (!d.length) break;
      m = sirala(d.map(k => ({t: +k.timestamp, o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume})).concat(m));
      const s = `&end=${m[0].t - 60}`;
      if (s === son) break;
      son = s;
    }
  } catch (e) { console.log(c, 'dakika Bitstamp', e.message); }
  if (m.length >= 250 && Date.now() / 1000 - m.at(-1).t < 600) return m;
  const d = await getir('https://api.exchange.coinbase.com/products/' + c + '-USD/candles?granularity=60');
  return sirala(d.map(k => ({t: k[0], l: k[1], h: k[2], o: k[3], c: k[4], v: k[5]})));
}
function oylar(m) {
  const c = m.map(x => x.c);
  const ema = n => c.reduce((e, x) => x * 2 / (n + 1) + e * (1 - 2 / (n + 1)), c[0]);
  const f = ema(9) / ema(21) - 1, son = m.at(-1);
  let art = 0, az = 0;
  c.slice(-15).forEach((x, i, a) => { if (i) { const d = x - a[i - 1]; if (d > 0) art += d; else az -= d; } });
  const rsi = art + az ? 100 * art / (art + az) : 50;
  const ort = m.slice(-21, -1).reduce((s, x) => s + x.v, 0) / 20, oran = ort ? son.v / ort : 0;
  const puan = (f > 2e-4 ? 1 : f < -2e-4 ? -1 : 0) + (rsi > 55 && rsi < 75 ? 1 : rsi > 25 && rsi < 45 ? -1 : 0) + (oran > 1.5 ? (son.c > son.o ? 1 : -1) : 0);
  const a = m.slice(-15);
  let tr = 0;
  for (let i = 1; i < a.length; i++) tr += Math.max(a[i].h - a[i].l, Math.abs(a[i].h - a[i - 1].c), Math.abs(a[i].l - a[i - 1].c));
  return {puan, uygun: tr / 14 / son.c <= .005};
}
function hizliIsle(h, m, coin) {
  const kapali = m.filter(x => x.t + 60 <= Math.floor(Date.now() / 1000));
  if (!h.sonT) { h.sonT = kapali.at(-1).t; return; }           // ilk calisma: bundan sonrasi islenir
  if (kapali[0].t > h.sonT + 120) { h.poz = null; h.bekleyen = null; h.sonT = kapali[0].t; } // veri boslugu
  const kapat = (f, neden, z) => {
    const p = h.poz, y = p.yon === 'LONG' ? 1 : -1;
    const kar = h.bakiye * (y * (f / p.giris - 1) - KOM * (1 + f / p.giris));
    h.bakiye += kar; h.toplam++; if (kar > 0) h.kazanan++;
    h.tepe = Math.max(h.tepe, h.bakiye); h.dd = Math.max(h.dd, 1 - h.bakiye / h.tepe);
    h.islemler.unshift({zaman: z, acilis: p.zaman, yon: p.yon, giris: p.giris, cikis: f, kar, neden});
    h.islemler.length = Math.min(h.islemler.length, 50);
    appendFileSync(CIKTI + '/hizli.csv', [new Date(z * 1000).toISOString(), p.yon, p.giris, f, kar.toFixed(2), h.bakiye.toFixed(2), neden, coin].join(',') + '\n');
    h.poz = null;
  };
  kapali.forEach((k, i) => {
    if (k.t <= h.sonT || i < 199) return;
    // onceki mumun karari bu mumun acilisinda uygulanir
    if (h.bekleyen === 'KAPAT' && h.poz) kapat(k.o, 'sinyal dondu', k.t);
    else if (h.bekleyen && h.bekleyen !== 'KAPAT' && !h.poz && h.bakiye > 1) h.poz = {yon: h.bekleyen, giris: k.o, zaman: k.t};
    h.bekleyen = null;
    if (h.poz) {
      const y = h.poz.yon === 'LONG' ? 1 : -1, z = h.poz.giris * (1 - y * .005), hd = h.poz.giris * (1 + y * .01);
      if (y > 0 ? k.l <= z : k.h >= z) kapat(z, 'zarar kes', k.t);
      else if (y > 0 ? k.h >= hd : k.l <= hd) kapat(hd, 'kar al', k.t);
    }
    const q = oylar(kapali.slice(i - 198, i + 1));
    if (h.poz) { if (h.poz.yon === 'LONG' ? q.puan < 0 : q.puan > 0) h.bekleyen = 'KAPAT'; }
    else if (q.uygun && Math.abs(q.puan) >= 2) h.bekleyen = q.puan > 0 ? 'LONG' : 'SHORT';
    h.sonT = k.t;
  });
}
// Ana para uc coine esit bolunur.
const COINLER = ['BTC', 'ETH', 'SOL'], PAY = BASLANGIC / COINLER.length;
const yeniHesap = () => ({bakiye: PAY, poz: null, bekleyen: null, islemler: [], toplam: 0, kazanan: 0, tepe: PAY, dd: 0, bas: simdi, sonT: 0});
const anlik = eski?.anlik ?? {};
// Onceki tek BTC hesabindan gecis (kapanmis islem yokken).
if (!anlik.BTC && eski?.hizli && !eski.hizli.toplam) anlik.BTC = {...eski.hizli, bakiye: PAY, tepe: PAY};
const dks = eski?.dks ?? {BTC: eski?.dakika ?? []};
for (const c of COINLER) {
  anlik[c] ??= yeniHesap();
  try {
    const d = await dakika(c, c === 'BTC' ? 1500 : 1000);
    hizliIsle(anlik[c], d, c);
    anlik[c].fiyat = d.at(-1).c;
    anlik[c].zaman = d.at(-1).t;
    dks[c] = d.slice(c === 'BTC' ? -1500 : -1000).map(k => [k.t, k.o, k.h, k.l, k.c, Math.round(k.v * 100) / 100]);
  } catch (e) { console.log(c, 'anlik demo atlandi:', e.message); }
}

const kisa = x => x.slice(-500).map(k => [k.t, k.o, k.h, k.l, k.c, Math.round(k.v * 100) / 100]);
const mumlar = {BTC: kisa(m)};
for (const c of ['ETH', 'SOL']) {
  try { mumlar[c] = kisa((await veri(c, 500)).m); } catch (e) { console.log(e.message); }
}
writeFileSync(yol, JSON.stringify({guncelleme: simdi, kaynak, fiyat, sonMum: sonMumT, ...q, F, sinyal, kasa, anlik, dks, mumlar, raporTamam: eski?.raporTamam}));
const csv = CIKTI + '/kayit.csv';
if (!existsSync(csv)) writeFileSync(csv, 'zaman_utc,kaynak,fiyat,p_long,p_short,sinyal,pozisyon,bakiye\n');
appendFileSync(csv, [new Date(simdi * 1000).toISOString(), kaynak, fiyat, q.long.toFixed(4), q.short.toFixed(4), sinyal, kasa.poz?.yon ?? '', kasa.bakiye.toFixed(2)].join(',') + '\n');
console.log(kaynak, fiyat, q, sinyal, 'pozisyon', kasa.poz?.yon ?? 'yok');
