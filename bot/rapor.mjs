// 24 saatlik SANAL demo raporu (yalnizca bir kez uretilir).
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
const DIZIN = process.argv[2] || '.';
const yol = DIZIN + '/durum.json';
const d = JSON.parse(readFileSync(yol));
const k = d.kasa, simdi = d.guncelleme, hesaplar = Object.entries(d.anlik ?? {});
const h = d.anlik?.BTC;
if (!h || d.raporTamam || simdi < h.bas + 86400) process.exit(0);
const tr = t => new Date(t * 1000).toLocaleString('tr-TR', {timeZone: 'Europe/Istanbul'});
const para = x => x.toFixed(2) + ' $';
const csv = DIZIN + '/islemler.csv';
const isl = existsSync(csv) ? readFileSync(csv, 'utf8').trim().split('\n').filter(Boolean).map(s => {
  const [z, yon, giris, cikis, kar, bakiye, neden, coin] = s.split(',');
  return {z: Date.parse(z) / 1000, yon, giris: +giris, cikis: +cikis, kar: +kar, bakiye: +bakiye, neden, coin};
}) : [];
const topla = a => a.reduce((t, x) => t + x, 0);
const grup = (ad, a) => `| ${ad} | ${a.length} | ${a.length ? (100 * a.filter(x => x.kar > 0).length / a.length).toFixed(0) + '%' : '-'} | ${para(topla(a.map(x => x.kar)))} |`;
const komisyon = topla(isl.map(x => (x.bakiye - x.kar) * .001 * (1 + x.cikis / x.giris)));
const nedenler = [...new Set(isl.map(x => x.neden))];
const acik = hesaplar.filter(([, x]) => x.poz).map(([c, x]) => `${c} ${x.poz.yon} (giris ${x.poz.giris}, simdi ${x.fiyat})`).join('; ') || 'yok';
const bakiye = topla(hesaplar.map(([, x]) => x.bakiye));
const metin = `@can-codeeng 24 saatlik SANAL demo raporu. Gercek para yok.

Donem: ${tr(h.bas)} - ${tr(simdi)} (Istanbul)

## Anlik demo (1 dakikalik, sik islem yapan kurallar)
- Baslangic: 3000.00 $ (coin basina 1000 $)
- Bakiye (kapanan islemler): **${para(bakiye)}** (${para(bakiye - 3000)})
- Coin bazinda en buyuk dusus: ${hesaplar.map(([c, x]) => `${c} %${(x.dd * 100).toFixed(1)}`).join(', ')}
- Odenen komisyon: ${para(komisyon)}
- Komisyon olmasa kar/zarar toplami yaklasik: ${para(topla(isl.map(x => x.kar)) + komisyon)}
- Acik pozisyon (bakiyeye dahil degil): ${acik}

| Grup | Islem | Kazanma | Kar/Zarar |
|---|---|---|---|
${grup('Tumu', isl)}
${['BTC', 'ETH', 'SOL'].map(c => grup(c, isl.filter(x => x.coin === c))).join('\n')}
${grup('Long', isl.filter(x => x.yon === 'LONG'))}
${grup('Short', isl.filter(x => x.yon === 'SHORT'))}
${nedenler.map(n => grup('Cikis: ' + n, isl.filter(x => x.neden === n))).join('\n')}

## Saatlik model
- Bakiye: **${para(k.bakiye)}**, kapanan islem: ${k.toplam}, kazanan: ${k.kazanan}
- Acik pozisyon: ${k.poz ? `${k.poz.yon}, giris ${k.poz.giris}, su anki BTC ${d.fiyat}` : 'yok'}

24 saat, bir stratejinin iyi ya da kotu oldugunu kanitlamaya yetmez. Short islemler Turkiye'deki platformlarda yasaktir.
`;
writeFileSync(DIZIN + '/rapor.md', metin);
d.raporTamam = simdi;
writeFileSync(yol, JSON.stringify(d));
writeFileSync(DIZIN + '/../rapor_yeni.md', metin);
