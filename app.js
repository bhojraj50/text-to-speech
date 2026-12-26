{
const $ = id => document.getElementById(id);
const synth = window.speechSynthesis;
const KEY = 'tts-reader';
const PLAY = 'M15 8v32l26-16z', PAUSE = 'M12 8h9v32h-9zM27 8h9v32h-9z';
const SAMPLES = {
  en: 'The lighthouse keeper climbed one hundred and twelve steps every evening. At the top, she lit the lamp, opened a window, and listened to the sea.\n\nSome nights it whispered. Other nights it roared. She wrote down what she heard, word for word, and read it aloud to the ships.',
  hi: 'हर शाम वह नदी के किनारे बैठकर एक कहानी पढ़ता था। धीरे-धीरे गाँव के बच्चे भी सुनने आने लगे। अब वहाँ रोज़ एक नई कहानी सुनाई जाती है।',
  es: 'Cada mañana, la panadera abre la ventana antes de encender el horno. El olor del pan llega hasta la plaza. Los vecinos dicen que es el mejor despertador del pueblo.',
  fr: 'Le train part à huit heures, mais Louise arrive toujours en avance. Elle aime regarder les voyageurs. Chacun, pense-t-elle, transporte une histoire dans sa valise.'
};

let voices = [], voice = null;
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}

// Playback: `chunks` are sentence-sized pieces of the text; `at` is the character reached.
let mode = 'idle', chunks = [], cur = 0, at = 0, run = 0, undo = null, watchdog = 0, restart = 0;
let utterance = null; // kept referenced: some browsers drop events if it is garbage collected

const status = t => { $('status').textContent = t; };
const baseLang = l => l.replace('_', '-').split('-')[0].toLowerCase();
function save() {
  const s = { text: $('text').value, voice: voice?.voiceURI || saved.voice, rate: $('rate').value, pitch: $('pitch').value, volume: $('volume').value };
  saved = s;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
}

/* ---- text ---- */
// Speaking sentence by sentence avoids browsers cutting off long passages.
function split(text) {
  const out = [];
  const add = (start, s) => { if (/[\p{L}\p{N}]/u.test(s)) out.push({ start, text: s }); };
  let parts;
  if (window.Intl?.Segmenter) {
    parts = [...new Intl.Segmenter(voice?.lang.replace('_', '-') || 'en', { granularity: 'sentence' }).segment(text)].map(s => [s.index, s.segment]);
  } else {
    parts = [...text.matchAll(/[^.!?।\n]+[.!?।\n]*\s*/g)].map(m => [m.index, m[0]]);
  }
  for (let [i, s] of parts) {
    while (s.length > 220) {
      const cut = s.lastIndexOf(' ', 200) + 1 || 200;
      add(i, s.slice(0, cut));
      i += cut; s = s.slice(cut);
    }
    add(i, s);
  }
  return out;
}

function count() {
  const t = $('text').value, words = (t.match(/\S+/g) || []).length;
  const sec = Math.round(t.length / 15 / $('rate').value);
  const time = sec < 60 ? `${sec} sec` : `${Math.floor(sec / 60)} min ${sec % 60} sec`;
  $('count').textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}, ${t.length.toLocaleString()} characters` + (words ? `, about ${time}` : '');
}

function setText(t, canUndo = true) {
  stop();
  undo = canUndo && $('text').value ? $('text').value : null;
  $('text').value = t;
  $('clear').textContent = undo !== null ? 'Undo' : 'Clear';
  count(); save();
}

/* ---- voices ---- */
function langName(code) {
  try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code) || code; } catch { return code; }
}
function options(sel, list, value) {
  sel.replaceChildren(...list.map(([v, label]) => new Option(label, v)));
  sel.value = value;
}
function chooseVoice(v) {
  voice = v;
  const lang = baseLang(v.lang);
  $('lang').value = lang;
  const list = voices.filter(x => baseLang(x.lang) === lang);
  options($('voice'), list.map(x => [x.voiceURI, `${x.name} (${x.lang.replace('_', '-')})`]), v.voiceURI);
}
function bestVoice(lang) {
  const list = voices.filter(v => baseLang(v.lang) === lang);
  return list.find(v => v.default) || list.find(v => v.lang.replace('_', '-') === navigator.language) || list[0];
}
function loadVoices() {
  voices = synth.getVoices();
  const none = !voices.length;
  $('lang').disabled = $('voice').disabled = none;
  if (none) {
    options($('lang'), [['', 'Device default']], '');
    options($('voice'), [['', 'Device default']], '');
    return;
  }
  const langs = [...new Set(voices.map(v => baseLang(v.lang)))].map(l => [l, langName(l)]).sort((a, b) => a[1].localeCompare(b[1]));
  options($('lang'), langs, '');
  chooseVoice(voices.find(v => v.voiceURI === (voice?.voiceURI || saved.voice)) || bestVoice(baseLang(navigator.language || 'en')) || voices.find(v => v.default) || voices[0]);
}

/* ---- playback ---- */
function show() {
  const active = mode !== 'idle', playing = mode === 'playing';
  $('icon').setAttribute('d', playing ? PAUSE : PLAY);
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('text').hidden = active; $('reader').hidden = !active; $('edit').hidden = !active;
  for (const id of ['prev', 'next', 'stop', 'pos']) $(id).disabled = !active;
  if (!active) $('pos').value = 0;
}
function drawReader() {
  const t = $('text').value, nodes = [];
  let end = 0;
  chunks.forEach((c, i) => {
    if (c.start > end) nodes.push(t.slice(end, c.start));
    c.el = document.createElement('span');
    c.el.dataset.i = i;
    c.el.textContent = c.text;
    nodes.push(c.el);
    end = c.start + c.text.length;
  });
  nodes.push(t.slice(end));
  $('reader').replaceChildren(...nodes);
}
function unmark(c) { if (c?.el) { c.el.textContent = c.text; c.el.className = ''; } }
function mark(offset, len) {
  const c = chunks[cur];
  c.el.className = 'now';
  if (len) {
    const m = document.createElement('mark');
    m.textContent = c.text.slice(offset, offset + len);
    c.el.replaceChildren(c.text.slice(0, offset), m, c.text.slice(offset + len));
  } else c.el.textContent = c.text;
  $('pos').value = 100 * (c.start + offset) / ($('text').value.length || 1);
  const r = $('reader'), top = (c.el.querySelector('mark') || c.el).offsetTop;
  if (top < r.scrollTop + 10 || top > r.scrollTop + r.clientHeight - 70) r.scrollTop = top - r.clientHeight / 3;
}
function halt() { run++; clearTimeout(watchdog); clearTimeout(restart); synth.cancel(); }

function speakFrom(i, offset = 0) {
  halt();
  if (i >= chunks.length) return stop('Finished');
  if (i !== cur) unmark(chunks[cur]);
  cur = i; at = offset; mode = 'playing';
  show(); mark(offset, 0);
  status(`Sentence ${i + 1} of ${chunks.length}`);
  const id = run, c = chunks[i];
  const u = utterance = new SpeechSynthesisUtterance(c.text.slice(offset));
  if (voice) { u.voice = voice; u.lang = voice.lang.replace('_', '-'); }
  u.rate = +$('rate').value; u.pitch = +$('pitch').value; u.volume = +$('volume').value;
  u.onstart = () => { if (id === run) clearTimeout(watchdog); };
  u.onboundary = e => {
    if (id !== run || (e.name && e.name !== 'word')) return;
    clearTimeout(watchdog);
    at = offset + e.charIndex;
    mark(at, e.charLength || (c.text.slice(at).match(/^\S+/) || [''])[0].length);
    $('cone').classList.toggle('beat');
  };
  u.onend = () => { if (id === run) { unmark(c); speakFrom(i + 1); } };
  u.onerror = e => {
    if (id !== run) return;
    stop(e.error === 'not-allowed' ? 'The browser blocked speech. Press play again.' : 'This voice could not read the text. Try another voice.');
  };
  synth.resume();
  synth.speak(u);
  watchdog = setTimeout(() => {
    if (id === run) stop('No sound started. Try another voice, or open this page in Chrome, Edge or Safari.');
  }, 8000);
}
function play() {
  if (mode === 'playing') return pause();
  if (mode === 'paused') return speakFrom(cur, at);
  chunks = split($('text').value);
  if (!chunks.length) { status('Add some text first.'); $('text').focus(); return; }
  cur = 0;
  drawReader();
  speakFrom(0);
}
// Native pause is unreliable on Android and with online voices, so stop and remember the word.
function pause() { halt(); mode = 'paused'; $('cone').classList.remove('beat'); show(); status('Paused'); }
function stop(message = 'Ready') {
  if (synth) halt();
  mode = 'idle'; at = cur = 0; chunks = [];
  $('cone').classList.remove('beat');
  show(); status(message);
}
function jump(i) {
  i = Math.max(0, Math.min(chunks.length - 1, i));
  if (mode === 'playing') return speakFrom(i);
  unmark(chunks[cur]); cur = i; at = 0; mark(0, 0);
}
// Apply a changed setting straight away, carrying on from the current word.
function applySound() {
  save();
  if (mode !== 'playing') return;
  clearTimeout(restart);
  restart = setTimeout(() => speakFrom(cur, at), 200);
}
function outputs() {
  $('rateOut').textContent = (+$('rate').value).toFixed(1) + '×';
  $('pitchOut').textContent = (+$('pitch').value).toFixed(1);
  $('volumeOut').textContent = Math.round($('volume').value * 100) + '%';
  count();
}

/* ---- events ---- */
$('play').onclick = play;
$('stop').onclick = $('edit').onclick = () => { stop(); $('text').focus(); };
$('prev').onclick = () => jump(cur - 1);
$('next').onclick = () => jump(cur + 1);
$('pos').onchange = e => {
  const target = e.target.value / 100 * $('text').value.length;
  let i = 0;
  chunks.forEach((c, n) => { if (c.start <= target) i = n; });
  jump(i);
};
$('reader').onclick = e => { const s = e.target.closest('[data-i]'); if (s && !String(getSelection())) jump(+s.dataset.i); };
$('text').oninput = () => { undo = null; $('clear').textContent = 'Clear'; count(); save(); };
$('clear').onclick = () => undo !== null ? setText(undo, false) : setText('');
$('sample').onchange = e => {
  const lang = e.target.value;
  e.target.value = '';
  if (!lang) return;
  setText(SAMPLES[lang]);
  const v = bestVoice(lang);
  if (v) { if (!voice || baseLang(voice.lang) !== lang) chooseVoice(v); save(); }
  else if (voices.length) status(`This device has no ${langName(lang)} voice. Add one in its speech settings.`);
};
async function readFile(f) {
  if (!f) return;
  if (f.size > 1e6) return status('That file is over 1 MB. Try a shorter one.');
  const t = await f.text();
  if (t.includes('\0')) return status('That is not a plain text file.');
  setText(t);
  status(`Opened ${f.name}`);
}
$('open').onclick = () => $('file').click();
$('file').onchange = e => { readFile(e.target.files[0]); e.target.value = ''; };
$('lang').onchange = e => { chooseVoice(bestVoice(e.target.value)); applySound(); };
$('voice').onchange = e => { voice = voices.find(v => v.voiceURI === e.target.value) || voice; applySound(); };
for (const id of ['rate', 'pitch', 'volume']) { $(id).oninput = outputs; $(id).onchange = applySound; }
$('reset').onclick = () => { for (const id of ['rate', 'pitch', 'volume']) $(id).value = 1; outputs(); applySound(); };
addEventListener('pagehide', () => synth?.cancel());

/* ---- start ---- */
$('text').value = saved.text ?? SAMPLES.en;
for (const id of ['rate', 'pitch', 'volume']) if (saved[id] != null) $(id).value = saved[id];
outputs(); show();
if (synth) {
  loadVoices();
  synth.addEventListener?.('voiceschanged', loadVoices);
} else {
  $('play').disabled = $('lang').disabled = $('voice').disabled = true;
  status('This browser cannot speak text. Open the page in Chrome, Edge, Safari or Firefox.');
}
}
