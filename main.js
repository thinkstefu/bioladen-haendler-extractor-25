import { Actor, Dataset, log } from 'apify';
import { chromium } from 'playwright';

const SEARCH_URL = 'https://www.bioladen.de/bio-haendler-suche';
const ZIP_INPUT_SEL = 'input[name*="searchplz"], input[placeholder*="PLZ"], input[type="search"], input[type="text"]';
const RADIUS_SELECT_SEL = 'select[name*="distance"], select#distance, select[id*="distance"]';
const HIDDEN_DISTANCE_SEL = 'input[name="tx_biohandel_plg[distance]"]';
const FIND_CANDIDATES = 'a:has-text("BIO-HÄNDLER FINDEN"), a:has-text("BIO-H\\u00c4NDLER FINDEN"), button:has-text("BIO-HÄNDLER FINDEN"), button:has-text("BIO-H\\u00c4NDLER FINDEN"), [role="button"]:has-text("BIO-HÄNDLER FINDEN"), [role="button"]:has-text("BIO-H\\u00c4NDLER FINDEN")';
const DETAILS_CANDIDATES = 'a:has-text("DETAILS"), button:has-text("DETAILS"), [role="button"]:has-text("DETAILS")';
const MODAL_SEL = '.modal, [role="dialog"]';
const STEP_TIMEOUT = 15000;
const MODAL_TIMEOUT = 5500;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const padZip = (z) => (''+z).padStart(5, '0');
const isEmpty = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const clean = (s) => typeof s === 'string' ? s.replace(/\s+/g,' ').trim() : s;
const recKey = (r) => [ (r.name||'').toLowerCase().trim(), (r.strasse||'').toLowerCase().trim(), (r.plz||'').trim() ].join('||');

async function firstVisible(ctx, selector) {
  const nodes = ctx.locator(selector);
  const n = await nodes.count();
  for (let i=0;i<n;i++) {
    const el = nodes.nth(i);
    try { if (await el.isVisible()) return el; } catch {}
  }
  return null;
}

async function dismissCookieBanners(ctx) {
  const cands = [
    '[data-testid="uc-accept-all-button"]',
    'button:has-text("Akzeptieren")',
    'button:has-text("Einverstanden")',
    'button:has-text("Zustimmen")',
    '#usercentrics-root button:has-text("Zustimmen")',
  ];
  for (const sel of cands) {
    const el = await firstVisible(ctx, sel);
    if (el) { try { await el.click({ timeout: 900 }); } catch {} }
  }
}

async function forceRadius50(ctx) {
  const sel = await firstVisible(ctx, RADIUS_SELECT_SEL);
  if (sel) {
    try { await sel.selectOption({ label: '50 km' }); } catch {}
    try { await sel.selectOption({ value: '50' }); } catch {}
    try {
      await ctx.evaluate((el)=>{
        if (el && el.tagName) {
          el.value = '50';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, await sel.elementHandle());
    } catch {}
  }
  try {
    await ctx.evaluate((hiddenSel)=>{
      const h = document.querySelector(hiddenSel);
      if (h) h.value = '50';
    }, HIDDEN_DISTANCE_SEL);
  } catch {}
  try {
    const v = await ctx.evaluate((sel, hiddenSel)=>{
      const s = document.querySelector(sel);
      const h = document.querySelector(hiddenSel);
      return { select: s ? s.value : null, hidden: h ? h.value : null };
    }, RADIUS_SELECT_SEL, HIDDEN_DISTANCE_SEL);
    log.info(`Radius gesetzt: select=${v.select} hidden=${v.hidden}`);
  } catch {}
}

async function enableAllTypes(ctx) {
  const flip = async (label, wantOn) => {
    const box = ctx.locator(`text=^\\s*${label}\\s*$`).first();
    if (!await box.count()) return;
    const parent = box.locator('xpath=..');
    const isOn = await parent.locator('.on, [aria-checked="true"], input:checked').count().catch(()=>0) > 0;
    if ((wantOn && !isOn) || (!wantOn && isOn)) {
      try { await parent.click({ timeout: 800 }); } catch { try { await box.click({ timeout: 800 }); } catch {} }
      await sleep(120);
    }
  };
  await flip('Bioläden', true);
  await flip('Marktstände', true);
  await flip('Lieferservice', true);
}

async function autoScrollAll(ctx, maxLoops=8) {
  let stable = 0;
  for (let i=0;i<maxLoops;i++) {
    const h1 = await ctx.evaluate(()=>document.body.scrollHeight);
    await ctx.evaluate(()=>window.scrollBy(0, document.body.scrollHeight));
    await sleep(120);
    const h2 = await ctx.evaluate(()=>document.body.scrollHeight);
    if (h2 === h1) { stable++; if (stable>=2) break; } else { stable=0; }
  }
  await ctx.evaluate(()=>window.scrollTo(0,0)).catch(()=>{});
}

function extractOrt(fullText) {
  const m = fullText.match(/(\d{5})\s+([A-Za-zÄÖÜäöüß.'\- ]+?)(?=\s+(?:Telefon|Tel\.?|E-?Mail|Homepage|Mo\.|Sa\.|Fr\.|Öffnungszeiten|Besonderheiten)\b|$)/i);
  return m ? { plz: m[1], ort: clean(m[2]) } : { plz: null, ort: null };
}
function extractStrasse(prePlz) {
  if (!prePlz) return null;
  const m = prePlz.match(/([A-Za-zÄÖÜäöüß.'\- ]+\s+\d+[a-zA-Z]?(?:[\/\-]\d+[a-zA-Z]?)?)\s*$/);
  return m ? clean(m[1]) : null;
}
function splitNameStrasse(line) {
  const m = (line||'').match(/^(.*?)([A-Za-zÄÖÜäöüß.'\- ]+\s+\d+[a-zA-Z]?(?:[\/\-]\d+[a-zA-Z]?)?)\s*$/);
  if (m) return { name: clean(m[1]), strasse: clean(m[2]) };
  return { name: null, strasse: clean(line) };
}
function parseFromText(text) {
  text = clean(text || '');
  const email = (text.match(/mailto:([^\s)]+)/i)?.[1] || text.match(/E-?Mail\s*[:\-]?\s*([^\s,;]+)/i)?.[1]) || null;
  const telefon = (text.match(/(?:Telefon|Tel\.?)\s*[:\-]?\s*([+\d][\d \/\-\(\)]{6,})/i)?.[1]) || null;
  const pos = text.search(/\d{5}\s/);
  const pre = pos > -1 ? text.slice(0, pos) : '';
  const { plz, ort } = extractOrt(text);
  let strasse = extractStrasse(pre);
  if (!strasse && pre) {
    const s = splitNameStrasse(pre);
    if (s.strasse) strasse = s.strasse;
  }
  return { email: clean(email), telefon: clean(telefon), plz, ort, strasse };
}

async function parseModal(ctx) {
  const modal = ctx.locator(MODAL_SEL).first();
  await modal.waitFor({ state: 'visible', timeout: MODAL_TIMEOUT });
  const text = clean(await modal.textContent().catch(()=>''));
  let name = clean(await modal.locator('.modal-title, h1, h2, h3, strong').first().textContent().catch(()=>'')) || null;
  if (!name) {
    const headerLine = clean((await modal.locator('h1, h2, h3').first().textContent().catch(()=>'')));
    if (headerLine) name = headerLine;
  }
  const mailHref = await modal.locator('a[href^="mailto:"]').first().getAttribute('href').catch(()=>null);
  const webHref = await modal.locator('a[href^="http"]').first().getAttribute('href').catch(()=>null);
  const parsed = parseFromText(text);
  if (name) parsed.name = name;
  if (mailHref && mailHref.startsWith('mailto:')) parsed.email = clean(mailHref.replace(/^mailto:/i,''));
  if (webHref) parsed.webseite = clean(webHref);
  if (!parsed.kategorie) {
    if (/Liefer/.test(text)) parsed.kategorie = 'Lieferservice';
    else if (/Markt/.test(text)) parsed.kategorie = 'Marktstand';
    else parsed.kategorie = 'Bioladen';
  }
  return parsed;
}

function mergePreferFilled(oldObj={}, addObj={}) {
  const out = { ...oldObj };
  for (const [k,v] of Object.entries(addObj)) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) continue;
    if (out[k] === null || out[k] === undefined || (typeof out[k] === 'string' && out[k].trim() === '')) out[k] = v;
  }
  return out;
}

async function runZip(page, zip, recMap) {
  // navigate fresh for each zip to avoid stale state
  await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await dismissCookieBanners(page);

  const input = await firstVisible(page, ZIP_INPUT_SEL);
  if (input) { await input.fill(zip); await input.dispatchEvent('input'); }
  await forceRadius50(page);
  await enableAllTypes(page);

  const findBtn = await firstVisible(page, FIND_CANDIDATES);
  if (findBtn) { try { await findBtn.click({ timeout: 2000 }); } catch {} }
  else if (input) { try { await input.press('Enter'); } catch {} }

  await sleep(500);
  await autoScrollAll(page, 6);

  const total = await page.locator(DETAILS_CANDIDATES).count().catch(()=>0);
  log.info(`DETAILS buttons: ${total}`);

  for (let i=0;i<total;i++) {
    log.info(`→ DETAILS ${i+1}/${total}`);
    const btn = page.locator(DETAILS_CANDIDATES).nth(i);
    let cardText = '';
    try {
      const handle = await btn.elementHandle();
      const cardHandle = await page.evaluateHandle(el => (el.closest('.tx_biohandel_plg .row') || el.closest('.resultlist .row') || el.closest('article') || el.closest('.col-12')), handle);
      if (cardHandle) {
        cardText = await cardHandle.evaluate(n => n ? n.innerText : '');
      }
    } catch {}

    try { await btn.scrollIntoViewIfNeeded(); } catch {}
    try { await btn.click({ timeout: 2000 }); } catch { continue; }

    let rec = null;
    try { rec = await parseModal(page); } catch {}
    if (cardText) {
      const add = parseFromText(cardText);
      rec = mergePreferFilled(rec||{}, add||{});
    }
    if (rec) rec.quelle_plz = zip;

    try { await page.keyboard.press('Escape'); } catch {}
    try {
      const closeBtn = page.locator(`${MODAL_SEL} .close, ${MODAL_SEL} button:has-text("Schliessen"), ${MODAL_SEL} button:has-text("Schließen")`).first();
      if (await closeBtn.count()) await closeBtn.click({ timeout: 800 });
    } catch {}
    await sleep(80);

    if (rec && !(isEmpty(rec.plz) && isEmpty(rec.ort) && isEmpty(rec.email) && isEmpty(rec.telefon))) {
      const key = recKey(rec);
      const prev = recMap.get(key) || {};
      recMap.set(key, mergePreferFilled(prev, rec));
    }
  }
}

async function main() {
  const input = await Actor.getInput() || {};
  const zips = (input.zips || ["20095","80331","50667","60311","70173"]).map(z => (''+z).padStart(5,'0'));

  log.setLevel(log.LEVELS.INFO);
  log.info(`PLZ in Lauf: ${zips.length}`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT);

  const recMap = new Map();
  const pushed = new Set();

  for (let idx=0; idx<zips.length; idx++) {
    const zip = zips[idx];
    log.info(`=== ${idx+1}/${zips.length} | PLZ ${zip} ===`);
    try {
      await runZip(page, zip, recMap);
      const batch = [];
      for (const [k, r] of recMap.entries()) {
        if (pushed.has(k)) continue;
        pushed.add(k);
        batch.push({
          email: r.email||null,
          name: r.name||null,
          ort: r.ort||null,
          plz: r.plz||null,
          strasse: r.strasse||null,
          telefon: r.telefon||null,
          webseite: r.webseite||null,
          quelle_plz: r.quelle_plz||zip,
          kategorie: r.kategorie||null,
        });
      }
      if (batch.length) {
        await Dataset.pushData(batch);
        log.info(`PLZ ${zip}: ${batch.length} neue Datensätze gespeichert`);
      } else {
        log.info(`PLZ ${zip}: 0 neue Datensätze gespeichert`);
      }
    } catch (e) {
      log.warning(`PLZ ${zip} Fehler: ${e?.message||e}`);
    }
  }

  await browser.close();
}

await Actor.main(main);
