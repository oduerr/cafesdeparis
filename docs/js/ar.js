// TEST, only with ?ar=1 in the address: the run of the sun over the picture of the camera.
// To remove it: delete this file and tests/js/ar.test.js, and the line with "ar.js" in app.js.
// The picture of the camera goes into a <video> element and nowhere else: nothing is stored or sent.
// In a place it shows the sun of that place, in the list the sun at the position of the user: with roofs and shade where there are heights,
// elsewhere only the run of the sun (hours stay Paris time). ?ar=1&at=47.66,9.18 pretends a position.
import { STEP, STEPS, MIN_ELEVATION } from './model.js';
import { curves, AZ_MIN, AZ_STEP } from './chair.js';
import { pathOf, stateAt } from './view3d.js';
import { sunInto } from './sun.js';
import { fromParis, toParis } from './time.js';
import { getLang } from './i18n.js';
import { clock, verdict } from './views.js';
import { position, hasHeights, spot, wallsAt } from './here.js';

const RAD = Math.PI / 180;
/** Magnetic north lies this many degrees east of true north. Paris, end of 2026: 2.13°, World Magnetic Model 2025 (geomag.bgs.ac.uk). */
export const DECLINATION = 2.1;
/** Long side of the video of a usual main camera, in degrees. An estimate: a browser does not tell it. Two fingers change it. */
export const FOV = 65;

// ---------- directions ----------
// World: [east, north, up]. Device (W3C Device Orientation): x to the right, y to the top, z out of the screen.

export const direction = (az, el) => [Math.sin(az * RAD) * Math.cos(el * RAD), Math.cos(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const azimuthOf = (v) => (Math.atan2(v[0], v[1]) / RAD + 360) % 360;
const wrap = (d) => ((d % 360) + 540) % 360 - 180;

/** Rz(alpha) · Rx(beta) · Ry(gamma) as a quaternion [w, x, y, z]: from the device to the world. */
export function quaternion(alpha, beta, gamma) {
  const [a, b, c] = [alpha, beta, gamma].map((x) => (x * RAD) / 2);
  const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [ca * cb * cc - sa * sb * sc, ca * sb * cc - sa * cb * sc, ca * cb * sc + sa * sb * cc, sa * cb * cc + ca * sb * sc];
}
/** The axes x, y, z of the device in the world. */
export function axes([w, x, y, z]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  ];
}
/** Turns a direction clockwise (seen from above) by d degrees: its azimuth grows by d. */
export const turn = (v, d) => { const c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [v[0] * c + v[1] * s, v[1] * c - v[0] * s, v[2]]; };

/** The camera at the back: angle = screen.orientation.angle; north = what must be added to the azimuths of the sensor. */
export function camera(q, angle = 0, north = 0) {
  const [X, Y, Z] = axes(q), c = Math.cos(angle * RAD), s = Math.sin(angle * RAD);
  return {
    right: turn(X.map((x, j) => c * x - s * Y[j]), north),
    up: turn(X.map((x, j) => s * x + c * Y[j]), north),
    ahead: turn(Z.map((x) => -x), north),
  };
}
/** A camera without sensors, turned by hand. */
export function handCamera(az, el) {
  return { right: direction(az + 90, 0), up: direction(az, el + 90), ahead: direction(az, el) };
}

/** Focal length in CSS px. The video fills the box like object-fit: cover, so a part of it may be cut off. */
export function focal(fov, w, h, vw = 0, vh = 0) {
  const has = vw > 0 && vh > 0, scale = has ? Math.max(w / vw, h / vh) : 1;
  return ((has ? Math.max(vw, vh) : Math.max(w, h)) * scale) / 2 / Math.tan((fov * RAD) / 2);
}
/** Direction → [x, y] on a screen of w × h, or null when it lies behind the camera. */
export function project(v, cam, f, w, h) {
  const d = dot(v, cam.ahead);
  if (d < 0.08) return null;
  return [w / 2 + (f * dot(v, cam.right)) / d, h / 2 - (f * dot(v, cam.up)) / d];
}

/**
 * iPhone: alpha has any zero, and webkitCompassHeading is a separate value (from magnetic north).
 * It belongs to the top of a phone that lies flat and to the back of a phone that stands upright; y − z is right for both.
 * Returns the correction for azimuths of the sensor, or null when the phone is on its side, where the heading is not clear.
 */
export function headingOffset(q, heading) {
  const [X, Y, Z] = axes(q), v = Y.map((y, j) => y - Z[j]);
  return Math.abs(X[2]) > 0.5 || Math.hypot(v[0], v[1]) < 0.4 ? null : wrap(heading - azimuthOf(v));
}

/** Goes from a to b (quaternions): small trembling is held back, a real turn is followed at once. */
export function smooth(a, b, dt) {
  if (!a) return b;
  let c = a.reduce((s, x, j) => s + x * b[j], 0);
  const sign = c < 0 ? -1 : 1;
  c = Math.min(1, Math.abs(c));
  const deg = (2 * Math.acos(c)) / RAD, k = 1 - Math.exp((-dt / 160) * (1 + deg / 1.2));
  const r = a.map((x, j) => x + (b[j] * sign - x) * k), n = Math.hypot(...r);
  return r.map((x) => x / n);
}

// ---------- texts ----------
const TEXT = {
  de: {
    open: 'AR-Test', title: 'Sonne im Kamerabild', close: 'AR-Test schließen', start: 'Kamera starten', without: 'Ohne Kamera',
    intro: 'Halte das Handy hoch. Du siehst, wo die Sonne an diesem Tag entlangläuft.',
    place: 'Der Sonnenlauf stimmt in ganz Paris. Farben und Dächer stimmen nur an der Terrasse von {p}.',
    placeAt: 'Der Sonnenlauf gilt für den Ort in der Adresse ({p}). Dächer und Schatten fehlen hier.',
    openHere: 'AR-Test: mein Standort', finding: 'Dein Standort wird gesucht …', noPlace: 'Der Standort ist nicht freigegeben. Du kannst AR auch bei einem Lokal starten.',
    placeSpot: 'Sonnenlauf, Farben und Dächer gelten für deinen Standort, auf etwa {n} m genau.', placeHere: 'Der Sonnenlauf gilt für deinen Standort. Dächer und Schatten fehlen hier, denn dafür gibt es keine Höhendaten.',
    privacy: 'Das Kamerabild bleibt auf deinem Gerät. Nichts wird aufgenommen oder gesendet.',
    care: 'Nicht direkt in die Sonne schauen.', ask: 'Dein iPhone fragt gleich nach Bewegung und Kamera.',
    hint: 'Passt es nicht? Zieh das Bild seitlich, bis eine Hausecke passt. Zwei Finger ändern die Größe.',
    noCompass: 'Der Kompass meldet sich nicht. Zieh das Bild seitlich, bis es passt.',
    noSensors: 'Keine Bewegungssensoren gefunden. Zieh, um dich umzusehen.',
    deniedMotion: 'Bewegung ist nicht erlaubt. Zieh, um dich umzusehen. Zum Erlauben: Tab schließen und neu öffnen.',
    denied: 'Die Kamera ist nicht erlaubt. Es geht auch ohne Bild. Erlauben kannst du sie in den Einstellungen des Browsers.',
    noCamera: 'Keine Kamera gefunden. Es geht auch ohne Bild.', busy: 'Die Kamera startet nicht. Vielleicht nutzt sie gerade eine andere App.',
    left: 'Sonne links', right: 'Sonne rechts', higher: 'Sonne weiter oben', lower: 'Sonne weiter unten', pathLeft: 'Sonnenlauf links', pathRight: 'Sonnenlauf rechts', pathHigher: 'Sonnenlauf weiter oben', pathLower: 'Sonnenlauf weiter unten',
    night: '{t}: Sonne unter dem Horizont', sun: 'Sonne', tree: 'Bäume', shade: 'Schatten', roofs: 'Häuser', edge: 'Dachkante weiter oben', onlySun: 'Nur der Sonnenlauf, ohne Häuser', points: ['N', 'O', 'S', 'W'],
  },
  fr: {
    open: 'Test AR', title: 'Le soleil dans l’image', close: 'Fermer le test AR', start: 'Démarrer la caméra', without: 'Sans caméra',
    intro: 'Tiens le téléphone devant toi. Tu vois le chemin du soleil ce jour-là.',
    place: 'Le chemin du soleil est juste dans tout Paris. Les couleurs et les toits ne sont justes que sur la terrasse de {p}.',
    placeAt: 'Le chemin du soleil est celui du lieu dans l’adresse ({p}). Ici, pas de toits ni d’ombre.',
    openHere: 'Test AR : ma position', finding: 'Recherche de ta position…', noPlace: 'La position n’est pas autorisée. Tu peux aussi lancer l’AR depuis un café.',
    placeSpot: 'Le chemin du soleil, les couleurs et les toits valent pour ta position, à {n} m près environ.', placeHere: 'Le chemin du soleil vaut pour ta position. Ici, pas de toits ni d’ombre : les hauteurs manquent.',
    privacy: 'L’image de la caméra reste sur ton appareil. Rien n’est enregistré ni envoyé.',
    care: 'Ne regarde pas directement le soleil.', ask: 'Ton iPhone va demander l’accès au mouvement et à la caméra.',
    hint: 'Décalé ? Fais glisser l’image sur le côté jusqu’à ce qu’un coin de maison corresponde. Deux doigts changent la taille.',
    noCompass: 'La boussole ne répond pas. Fais glisser l’image sur le côté pour l’ajuster.',
    noSensors: 'Pas de capteurs de mouvement. Fais glisser pour regarder autour de toi.',
    deniedMotion: 'L’accès au mouvement est refusé. Fais glisser pour regarder autour. Pour l’autoriser : ferme l’onglet et rouvre-le.',
    denied: 'L’accès à la caméra est refusé. Cela marche aussi sans image. Tu peux l’autoriser dans les réglages du navigateur.',
    noCamera: 'Pas de caméra trouvée. Cela marche aussi sans image.', busy: 'La caméra ne démarre pas. Une autre appli l’utilise peut-être.',
    left: 'Soleil à gauche', right: 'Soleil à droite', higher: 'Soleil plus haut', lower: 'Soleil plus bas', pathLeft: 'Chemin du soleil à gauche', pathRight: 'Chemin du soleil à droite', pathHigher: 'Chemin du soleil plus haut', pathLower: 'Chemin du soleil plus bas',
    night: '{t} : soleil sous l’horizon', sun: 'Soleil', tree: 'Arbres', shade: 'Ombre', roofs: 'Maisons', edge: 'Bord du toit plus haut', onlySun: 'Seulement le chemin du soleil, sans maisons', points: ['N', 'E', 'S', 'O'],
  },
  en: {
    open: 'AR test', title: 'The sun in the camera picture', close: 'Close the AR test', start: 'Start the camera', without: 'Without camera',
    intro: 'Hold up your phone. You see the path of the sun on this day.',
    place: 'The path of the sun is right all over Paris. Colours and roofs are right only on the terrace of {p}.',
    placeAt: 'The path of the sun is for the place in the address ({p}). There are no roofs and no shade here.',
    openHere: 'AR test: my location', finding: 'Looking for your location…', noPlace: 'Location access is not allowed. You can also start AR from a café.',
    placeSpot: 'The path of the sun, colours and roofs are for your location, to within about {n} m.', placeHere: 'The path of the sun is for your location. There are no roofs and no shade here, because there are no heights.',
    privacy: 'The camera picture stays on your device. Nothing is recorded or sent.',
    care: 'Do not look directly into the sun.', ask: 'Your iPhone will ask for motion and for the camera.',
    hint: 'Does it not fit? Drag the picture sideways until the corner of a house fits. Two fingers change the size.',
    noCompass: 'The compass does not answer. Drag the picture sideways until it fits.',
    noSensors: 'No motion sensors found. Drag to look around.',
    deniedMotion: 'Motion is not allowed. Drag to look around. To allow it: close the tab and open it again.',
    denied: 'The camera is not allowed. It works without a picture too. You can allow it in the settings of the browser.',
    noCamera: 'No camera found. It works without a picture too.', busy: 'The camera does not start. Maybe another app is using it.',
    left: 'Sun on the left', right: 'Sun on the right', higher: 'Sun further up', lower: 'Sun further down', pathLeft: 'Path of the sun on the left', pathRight: 'Path of the sun on the right', pathHigher: 'Path of the sun further up', pathLower: 'Path of the sun further down',
    night: '{t}: sun below the horizon', sun: 'Sun', tree: 'Trees', shade: 'Shade', roofs: 'Houses', edge: 'Edge of the roof further up', onlySun: 'Only the path of the sun, without houses', points: ['N', 'E', 'S', 'W'],
  },
};
export const ALL_TEXTS = TEXT;
const t = (key, v = {}) => TEXT[getLang()][key].replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');

const COLOR = { sun: '#ffc91f', tree: '#7fae58', shade: '#8ea2e0' }, INK = '#14224d';
const CSS = `
#ar-open { flex: none; min-height: 44px; margin-left: auto; padding: 0 12px; border-radius: 8px; border: 1.5px solid var(--enamel); color: var(--enamel); font-weight: 700; font-size: 15px; }
#ar-open.cta { display: block; margin: 9px 0 0; padding: 0 14px; background: none; }
#ar-open + #open3d, #open3d + #ar-open { margin-left: 0; }
#ar { position: absolute; z-index: 3; inset: 0 0 var(--dock); overflow: hidden; color: #fff; background: linear-gradient(#5c8fd0, #c9dff2 60%, #aeb6c4); }
body.ar :is(#map, #top, #sheet, #view3d, #pick) { visibility: hidden; }
#ar video, #ar canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
#ar video { object-fit: cover; }
#ar canvas { touch-action: none; cursor: grab; }
#ar [hidden] { display: none; }
#ar-top { position: absolute; top: calc(var(--sat) + var(--gap)); left: var(--gap); right: var(--gap); display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; pointer-events: none; }
#ar-lg { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; min-height: 44px; padding: 4px 12px; border-radius: 10px; background: rgba(20, 34, 77, .78); font-size: 15px; font-weight: 600; }
#ar-lg i { display: inline-block; width: 16px; height: 6px; margin-right: 6px; border-radius: 3px; vertical-align: 3px; background: var(--c); }
#ar button { pointer-events: auto; min-height: 44px; border-radius: 8px; font-weight: 650; }
#ar-close { flex: none; width: 48px; min-height: 48px; font-size: 28px; line-height: 1; color: var(--ink); background: #fff; }
#ar-foot { position: absolute; left: var(--gap); right: var(--gap); bottom: var(--gap); max-width: 560px; margin: 0 auto; display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 12px; border-radius: 10px; background: rgba(20, 34, 77, .78); font-size: 14.5px; line-height: 1.3; pointer-events: none; }
#ar-foot > div { flex: 1; }
#ar-foot b { display: block; font-weight: 650; }
#ar #ar-verdict { font-size: 17px; font-weight: 700; margin-bottom: 2px; }
#ar-roofs { flex: none; padding: 0 12px; border: 1.5px solid #fff; color: #fff; }
#ar-roofs[aria-pressed=true] { background: #fff; color: var(--ink); }
#ar-card { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(400px, calc(100% - 24px)); max-height: calc(100% - 16px); overflow: auto; padding: 16px; border-radius: 14px; color: var(--ink); background: #fff; box-shadow: 0 6px 30px rgba(20, 34, 77, .4); }
#ar-card h2 { font-size: 22px; line-height: 1.15; font-weight: 750; font-stretch: 84%; }
#ar-card p { margin-top: 9px; font-size: 15.5px; line-height: 1.4; }
#ar-card div { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
#ar-card button { padding: 0 16px; border: 1.5px solid var(--enamel); color: var(--enamel); }
#ar-card button:disabled { opacity: .45; }
#ar-card button:first-child { background: var(--enamel); color: #fff; }
@media (min-width: 720px) { /* the plaque stands on the right of the panel: the text goes to its left */
  #ar { bottom: 0; }
  #ar-foot { right: auto; width: calc(var(--panel) - var(--gap)); margin: 0; }
  #ar-card { top: calc(50% - var(--dock) / 2); max-height: calc(100% - var(--dock) - 24px); }
}
@media (min-width: 720px) and (max-height: 560px) { #ar-card { left: var(--gap); top: 8px; transform: none; width: calc(var(--panel) - var(--gap)); max-height: calc(100% - 16px); padding: 12px 14px; } #ar-card p { margin-top: 6px; font-size: 14.5px; line-height: 1.3; } #ar-card div { margin-top: 8px; } }
`;

// ---------- the view ----------
class ArView {
  /** who: {M, i} = place i of a model, or {at: [lat, lon]} = only the sun, with the text `where`; or a promise of that */
  constructor(app, who, onClose) {
    Object.assign(this, { app, who: null, at: null, onClose, dead: false, live: false, stream: null, q: null, goal: null, offset: null, drag: 0, az: 180, el: 15, fov: FOV, mode: 'hand', roofs: true, turnNo: 0, pointers: new Map() });
    const iphone = typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function' && 'ongesturestart' in globalThis;
    const el = this.box = document.createElement('section');
    el.id = 'ar';
    el.setAttribute('aria-label', t('title'));
    el.innerHTML = '<video playsinline muted autoplay hidden></video><canvas role="img"></canvas>'
      + `<div id="ar-top"><div id="ar-lg"></div><button type="button" id="ar-close" aria-label="${t('close')}">×</button></div>`
      + `<div id="ar-foot" hidden><div><b id="ar-verdict"></b><span id="ar-say" role="status"></span><b>${t('care')}</b></div><button type="button" id="ar-roofs" aria-pressed="true">${t('roofs')}</button></div>`
      + `<div id="ar-card"><h2>${t('title')}</h2><p>${t('intro')} <b>${t('care')}</b></p><p id="ar-where" role="status">${t('finding')}</p><p>${t('privacy')}</p>${iphone ? `<p>${t('ask')}</p>` : ''}<div><button type="button" id="ar-go" disabled>${t('start')}</button><button type="button" id="ar-no" disabled>${t('without')}</button></div></div>`;
    document.body.append(el);
    document.body.classList.add('ar');
    this.$ = (id) => el.querySelector(`#${id}`);
    this.video = el.querySelector('video');
    this.canvas = el.querySelector('canvas');
    this.$('ar-close').onclick = () => onClose();
    this.$('ar-go').onclick = () => this.begin(true);
    this.$('ar-no').onclick = () => this.begin(false);
    this.$('ar-roofs').onclick = (e) => { this.roofs = !this.roofs; e.currentTarget.setAttribute('aria-pressed', String(this.roofs)); };
    this.gestures();
    this.off = new AbortController(); // ends all listeners outside of the box
    const on = (target, name2, f, more) => target.addEventListener(name2, f, { signal: this.off.signal, ...more });
    on(document, 'visibilitychange', () => { if (document.hidden) this.sleep(); else this.wake(); });
    on(window, 'pagehide', () => onClose(false));
    on(window, 'keydown', (e) => { // before app.js, which would close the place
      const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key];
      if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } else if (step && document.activeElement === this.canvas) { e.preventDefault(); this.move(-step[0], step[1]); }
    }, { capture: true });
    this.canvas.tabIndex = 0;
    this.sensor = (e) => this.sense(e);
    this.$('ar-close').focus({ preventScroll: true });
    if (who.then) who.then((w) => this.about(w), () => { if (!this.dead) this.$('ar-where').textContent = t('noPlace'); }); else this.about(who);
  }

  /** The place is known: the user can start. */
  about(who) {
    if (this.dead) return;
    this.who = who; this.at = who.at || null;
    this.app.S.look = this.at ? {} : { M: who.M, i: who.i }; // the chart in the time bar belongs to this place
    this.app.schedule(true);
    this.walls = who.walls || null;
    if (!this.at && !this.walls) wallsAt(who.M.venues[who.i], new URL('tiles/', document.baseURI)).then((w) => { this.walls = w; }, (e) => console.warn('houses:', e.message));
    this.$('ar-lg').innerHTML = (this.at ? ['sun'] : ['sun', 'tree', 'shade']).map((k) => `<span><i style="--c:${COLOR[k]}"></i>${t(k)}</span>`).join('');
    this.$('ar-roofs').hidden = !!this.at;
    this.$('ar-where').textContent = who.where;
    this.$('ar-go').disabled = this.$('ar-no').disabled = false;
    this.$('ar-go').focus({ preventScroll: true });
  }

  /** After a tap. The iPhone allows the question about motion only directly in a tap, so it comes first. */
  async begin(wanted) {
    this.$('ar-card').hidden = true;
    this.$('ar-foot').hidden = false;
    this.wanted = wanted;
    this.live = true;
    const sun = this.sun();
    this.az = sun.az; // without sensors the view starts towards the sun
    this.frame(performance.now());
    this.canvas.focus({ preventScroll: true });
    let motion = 'granted';
    const ask = globalThis.DeviceOrientationEvent?.requestPermission;
    if (typeof ask === 'function') try { motion = await ask.call(DeviceOrientationEvent, true); } catch { motion = 'denied'; }
    if (this.dead) return;
    this.motion = motion;
    await this.wake();
  }

  /** Starts sensors and camera, also after a return to the page. */
  async wake() {
    if (this.dead || !this.motion || document.hidden || this.awake) return;
    this.awake = true;
    const no = ++this.turnNo;
    this.cameraNote = '';
    if (this.motion === 'granted') {
      for (const n of ['deviceorientationabsolute', 'deviceorientation']) addEventListener(n, this.sensor);
      this.timer = setTimeout(() => this.say(), 2000); // until then the sensors may still wake up
    }
    this.say();
    this.last = 0;
    if (!this.wanted) return;
    let stream = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    } catch (e) {
      if (no !== this.turnNo) return;
      this.cameraNote = { NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'noCamera', OverconstrainedError: 'noCamera' }[e.name] || 'busy';
      this.say();
      return;
    }
    if (no !== this.turnNo) { for (const x of stream.getTracks()) x.stop(); return; } // closed or left while the browser was asking
    this.stream = stream;
    stream.getVideoTracks()[0].addEventListener('ended', () => { if (this.stream === stream) { this.endCamera(); this.cameraNote = 'busy'; this.say(); } });
    this.video.srcObject = stream;
    this.video.hidden = false;
    this.video.play().catch(() => { /* autoplay does the same */ });
  }
  endCamera() {
    for (const x of this.stream?.getTracks() || []) x.stop();
    this.stream = null;
    this.video.srcObject = null;
    this.video.hidden = true;
  }
  /** Stops camera and sensors. */
  sleep() {
    this.turnNo++; this.awake = false;
    clearTimeout(this.timer);
    for (const n of ['deviceorientationabsolute', 'deviceorientation']) removeEventListener(n, this.sensor);
    this.endCamera();
  }

  sense(e) {
    if (e.beta == null || e.gamma == null) return;
    const real = e.type === 'deviceorientationabsolute' || e.absolute === true, had = this.mode;
    if (real) this.mode = 'compass';
    else if (this.mode === 'compass' && !('webkitCompassHeading' in e)) return; // the same turn once more, with any zero
    this.goal = quaternion(e.alpha || 0, e.beta, e.gamma);
    if (!real) {
      if (this.mode === 'hand') this.mode = 'loose';
      if (e.webkitCompassHeading >= 0 && !(e.webkitCompassAccuracy < 0)) {
        const o = headingOffset(this.goal, e.webkitCompassHeading);
        if (o != null) this.offset = this.offset == null ? o : this.offset + wrap(o - this.offset) * 0.04;
        if (this.offset != null) this.mode = 'compass';
      }
    } else this.offset = null;
    if (had !== this.mode) {
      if (had === 'loose' && real) this.q = null; // another zero: do not turn slowly from one to the other
      // without a compass north is unknown: begin with the sun in front of the user, dragging does the rest
      this.drag = this.mode === 'loose' ? wrap(this.sun().az - azimuthOf(camera(this.goal).ahead)) : 0;
      this.say();
    }
  }

  say() {
    const quiet = this.motion === 'granted' && this.mode === 'hand' && this.awake && !this.told;
    let s = { compass: 'hint', loose: 'noCompass' }[this.mode] || (this.motion === 'denied' ? 'deniedMotion' : 'noSensors');
    if (quiet) { this.told = true; s = null; } // the first second: wait for the sensors
    this.$('ar-say').textContent = [this.cameraNote && t(this.cameraNote), s && t(s)].filter(Boolean).join(' ');
  }

  /** The hand moves the picture: d in px. With sensors only sideways, that corrects the compass. */
  move(dx, dy) {
    const deg = 1 / (this.focal || 600) / RAD;
    if (this.mode === 'hand') { this.az -= dx * deg; this.el = Math.min(89, Math.max(-60, this.el + dy * deg)); } else this.drag -= dx * deg;
  }
  gestures() {
    const c = this.canvas, P = this.pointers, gap = () => { const [a, b] = [...P.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    const zoom = (k) => { this.fov = Math.min(110, Math.max(35, (2 * Math.atan(Math.tan((this.fov * RAD) / 2) / k)) / RAD)); };
    c.addEventListener('pointerdown', (e) => { if (e.button) return; c.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); });
    c.addEventListener('pointermove', (e) => {
      const old = P.get(e.pointerId);
      if (!old) return;
      const before = P.size === 2 && gap();
      P.set(e.pointerId, [e.clientX, e.clientY]);
      if (P.size === 1) this.move(e.clientX - old[0], e.clientY - old[1]);
      else if (before > 20) zoom(Math.max(20, gap()) / before);
    });
    for (const n of ['pointerup', 'pointercancel']) c.addEventListener(n, (e) => P.delete(e.pointerId));
    c.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY / 800)); }, { passive: false });
  }

  /** Sun and path at the time that the app shows. */
  sun() {
    const { S } = this.app, { M, i } = this.who, key = S.day, D = this.at ? null : M.day(S.day);
    if (key !== this.key) {
      this.key = key;
      this.path = this.at ? [] : pathOf(D, i);
      this.sky = this.at ? null : curves(M, i);
      if (this.at) this.path = Array.from({ length: STEPS }, (_, k) => {
        const p = sunInto(fromParis(S.day, k * STEP), this.at[0], this.at[1], {});
        return { az: p.azimuth, el: p.elevation, min: k * STEP, state: 'sun', label: k % 12 ? '' : String(k / 12) };
      });
      this.path = this.path.filter((p) => p.el > -1);
      this.noon = this.path.reduce((a, p) => (p.el > a.el ? p : a), this.path[0]);
    }
    const k = Math.min(STEPS - 1, Math.round(S.min / STEP));
    if (this.at) {
      const p = sunInto(fromParis(S.day, S.min), this.at[0], this.at[1], {});
      return { az: p.azimuth, el: p.elevation, state: p.elevation < MIN_ELEVATION ? 'night' : 'sun' };
    }
    const a = Math.min(STEPS - 2, Math.floor(S.min / STEP)), f = S.min / STEP - a;
    return { az: D.az[a] + wrap(D.az[a + 1] - D.az[a]) * f, el: D.el[a] + (D.el[a + 1] - D.el[a]) * f, state: stateAt(D, i, k) };
  }

  frame(now) {
    if (this.dead) return;
    this.raf = requestAnimationFrame((x) => this.frame(x));
    if (this.goal) { this.q = smooth(this.q, this.goal, this.last ? Math.min(200, now - this.last) : 1e4); this.last = now; }
    const angle = screen.orientation?.angle ?? globalThis.orientation ?? 0;
    const cam = this.mode === 'hand' || !this.q ? handCamera(this.az, this.el) : camera(this.q, angle, (this.offset || 0) + (this.mode === 'compass' ? DECLINATION : 0) + this.drag);
    this.draw(cam);
  }

  draw(cam) {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || !h) return;
    const sun = this.sun(), f = this.focal = focal(this.fov, w, h, this.video.videoWidth, this.video.videoHeight);
    const word1 = this.at ? t('onlySun') : verdict(this.who.M.day(this.app.S.day), this.who.i, Math.min(STEPS - 1, Math.round(this.app.S.min / STEP)), this.app.S.day === toParis(Date.now()).day);
    if (word1 !== this.said) this.$('ar-verdict').textContent = this.said = word1;
    // nothing has moved: nothing to draw
    const key = [w, h, dpr, f.toFixed(1), this.key, this.roofs, !!this.walls, sun.az.toFixed(2), sun.state, ...cam.right.map((x) => x.toFixed(4)), ...cam.ahead.map((x) => x.toFixed(4))].join();
    if (key === this.drawn) return;
    this.drawn = key;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'), P = (az, el) => project(direction(az, el), cam, f, w, h);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.lineCap = g.lineJoin = 'round';
    /** Lines through points; null ends a line. styles: [[colour, width], …] from the back to the front */
    const line = (pts, styles, dash = []) => {
      g.beginPath();
      let on = false;
      for (const p of pts) { if (!p) { on = false; continue; } g[on ? 'lineTo' : 'moveTo'](p[0], p[1]); on = true; }
      g.setLineDash(dash);
      for (const [col, lw] of styles) { g.strokeStyle = col; g.lineWidth = lw; g.stroke(); }
      g.setLineDash([]);
    };
    const word = (s, x, y, size = 16) => { g.font = `700 ${size}px Archivo, 'Helvetica Neue', Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 4; g.strokeStyle = 'rgba(255,255,255,.92)'; g.strokeText(s, x, y); g.fillStyle = INK; g.fillText(s, x, y); };

    line(Array.from({ length: 91 }, (_, j) => P(j * 4, 0)), [['rgba(20,34,77,.35)', 3], ['rgba(255,255,255,.75)', 1.4]]);
    TEXT[getLang()].points.forEach((s, j) => { const p = P(j * 90, 0); if (p) word(s, p[0], p[1] + 14, 15); });
    const above = this.roofs && this.sky ? this.houses(g, P, line, cam, w, h) : false;

    const pts = this.path.map((p) => ({ ...p, at: P(p.az, p.el) })), under = pts.map((p) => p.at);
    line(under, [[INK, 11]]);
    for (const state of ['shade', 'tree', 'sun']) line(pts.map((p, j) => (p.state === state || (p.state === 'night' && state === 'shade') || pts[j - 1]?.state === state ? p.at : null)), [[COLOR[state], 7]]);
    const s = sun.state === 'night' ? null : P(sun.az, sun.el);
    for (const p of pts) {
      if (!p.label || !p.at) continue;
      g.fillStyle = '#fff'; g.beginPath(); g.arc(p.at[0], p.at[1], 3, 0, 7); g.fill();
      if (!s || Math.hypot(p.at[0] - s[0], p.at[1] - 22 - s[1]) > 34) word(p.label, p.at[0], p.at[1] - 20);
    }
    if (s) {
      g.beginPath();
      for (let j = 0; j < 24; j++) { const a = (j * Math.PI) / 12, r = j % 2 ? 17 : 23; g[j ? 'lineTo' : 'moveTo'](s[0] + Math.cos(a) * r, s[1] + Math.sin(a) * r); }
      g.closePath();
      g.fillStyle = sun.state === 'sun' ? COLOR.sun : sun.state === 'tree' ? 'rgba(255,226,120,.75)' : 'rgba(255,255,255,.5)';
      g.strokeStyle = INK; g.lineWidth = 2.6; if (sun.state !== 'sun') g.setLineDash([4, 3.4]);
      g.fill(); g.stroke(); g.setLineDash([]);
    }
    // where to turn: to the sun, at night to the highest point of its path
    const goal = s || sun.state !== 'night' ? sun : this.noon, seen = P(goal.az, goal.el), night = sun.state === 'night';
    let way = '';
    if (!seen || seen[0] < 0 || seen[0] > w) way = dot(direction(goal.az, goal.el), cam.right) < 0 ? 'left' : 'right';
    else if (seen[1] < 0 || seen[1] > h) way = seen[1] < 0 ? 'higher' : 'lower';
    const say = way && t(night ? `path${way[0].toUpperCase()}${way.slice(1)}` : way), dark = night ? t('night', { t: clock(this.app.S.min) }) : '';
    const pill = (text, x, y) => { g.font = "700 17px Archivo, 'Helvetica Neue', Arial, sans-serif"; const wide = g.measureText(text).width + 28; const x0 = Math.min(w - wide - 10, Math.max(10, x - wide / 2)); g.fillStyle = 'rgba(20,34,77,.86)'; g.beginPath(); g.roundRect ? g.roundRect(x0, y - 20, wide, 40, 20) : g.rect(x0, y - 20, wide, 40); g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x0 + wide / 2, y + 1); };
    if (dark) pill(dark, w / 2, 96); else if (above && way !== 'higher') pill(`↑  ${t('edge')}`, w / 2, 96);
    if (way) pill({ left: `←  ${say}`, right: `${say}  →`, higher: `↑  ${say}`, lower: `↓  ${say}` }[way], { left: 0, right: w }[way] ?? w / 2, h * 0.42);
    this.state = { way, sun: s, cam, f }; // for the tests
    const label = [t('title'), dark, say].filter(Boolean).join('. ');
    if (label !== this.label) c.setAttribute('aria-label', this.label = label);
  }

  /** Houses as blue areas with their corners, trees as green ones. Returns true when the edge of the roofs lies above the picture. */
  houses(g, P, line, cam, w, h) {
    const W = this.walls, n = 720, { roofs, skyline } = this.sky, solid = new Float32Array(n), all = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const j = Math.round((k / 2 - AZ_MIN) / AZ_STEP), own = j >= 0 && j < roofs.length; // the profiles decide the colours of the path, so they come first
      solid[k] = own && !(W && roofs[j] > 63) ? roofs[j] : W ? W.roof[k] : 0;
      all[k] = own ? Math.max(solid[k], skyline[j]) : solid[k];
    }
    /** The point at this height, or the highest one that the projection still gives. */
    const upTo = (k, e) => { for (let x = Math.min(88, e); x > -40; x -= 4) { const p = P(k / 2, x); if (p) return p; } return null; };
    const area = (low, high, colour) => {
      g.beginPath();
      for (let k = 0; k < n; k++) {
        const m = (k + 1) % n;
        if (dot(direction(k / 2 + 0.25, 0), cam.ahead) < -0.3 || high[k] - low[k] < 0.3 || high[m] - low[m] < 0.3) continue;
        const q = [upTo(k, low[k]), upTo(m, low[m]), upTo(m, high[m]), upTo(k, high[k])];
        if (q.includes(null) || Math.max(...q.map((p) => p[0])) < -5 || Math.min(...q.map((p) => p[0])) > w + 5 || Math.abs(q[0][0] - q[1][0]) > w) continue;
        const over = Math.sign(q[1][0] - q[0][0]) * 0.6; // no gaps between the strips
        g.moveTo(q[0][0], q[0][1]); g.lineTo(q[1][0] + over, q[1][1]); g.lineTo(q[2][0] + over, q[2][1]); g.lineTo(q[3][0], q[3][1]);
      }
      g.fillStyle = colour; g.fill();
    };
    const foot = W ? W.foot : new Float32Array(n), at = (v, on) => Array.from({ length: n + 1 }, (_, k) => (on(k % n) ? P((k % n) / 2, v[k % n]) : null));
    const styles = [['rgba(20,34,77,.8)', 5], ['#fff', 2.2]];
    area(solid, all, 'rgba(96,160,80,.4)');
    area(foot, solid, 'rgba(60,88,190,.34)');
    line(at(all, (k) => all[k] > solid[k] + 0.3), [['rgba(28,70,40,.7)', 3.4], ['#cfe6b4', 1.6]], [5, 6]);
    line(at(solid, (k) => solid[k] > 1), styles);
    if (W) {
      line(at(foot, (k) => W.near[k] < 60), [['rgba(20,34,77,.5)', 3], ['rgba(255,255,255,.75)', 1.2]]);
      for (let k = 0; k < n; k++) if (W.corner[k]) line([P(k / 2, foot[k]), upTo(k, solid[k])], styles);
    }
    const mid = Math.round(azimuthOf(cam.ahead) * 2) % n, edge = P(mid / 2, solid[mid]);
    return solid[mid] > 1 && (!edge || edge[1] < 0);
  }

  destroy() {
    this.dead = true;
    this.app.S.look = null; this.app.schedule(true);
    this.sleep();
    this.off.abort();
    cancelAnimationFrame(this.raf);
    this.canvas.width = this.canvas.height = 0;
    this.box.remove();
    document.body.classList.remove('ar');
  }
}

/** The position of the user, with roofs and shade when there are heights around it. */
async function here(app) {
  const p = await position();
  if (hasHeights(app.M.areas, p)) {
    try {
      const s = await spot(p, app.M, new URL('tiles/', document.baseURI), '');
      if (s) return { M: s.M, i: 0, walls: s.walls, where: t('placeSpot', { n: Math.max(5, Math.round(p.acc / 5) * 5) }) };
    } catch (e) { console.warn('position:', e.message); }
  }
  return { at: [p.lat, p.lon], where: t('placeHere') };
}

// ---------- the button ----------
/** app = window.__app of app.js. Adds the button next to "3D" whenever the app writes the head of a place. */
export function start(app) {
  document.head.append(Object.assign(document.createElement('style'), { id: 'ar-css', textContent: CSS }));
  const at = (new URLSearchParams(location.search).get('at') || '').split(',').map(Number);
  const place = at.length === 2 && at.every(Number.isFinite) && Math.abs(at[0]) < 66 ? at : null;
  const head = document.getElementById('head');
  let view = null;
  const shut = () => { if (!view) return false; view.destroy(); view = null; api.view = null; document.getElementById('ar-open')?.focus({ preventScroll: true }); return true; };
  // The back button of a phone closes only this view: one more entry in the history with the same address.
  const close = (back = true) => { if (shut() && back && history.state?.ar) history.back(); };
  const open = () => {
    if (view) return;
    const i = app.S.sel;
    try { history.pushState({ ...history.state, ar: true }, ''); } catch { /* Safari: too many calls */ }
    view = api.view = new ArView(app, i < 0 ? here(app) : place ? { at: place, where: t('placeAt', { p: place.join(', ') }) } : { M: app.M, i, where: t('place', { p: app.M.venues[i].name }) }, close);
  };
  const add = () => {
    if (head.querySelector('#ar-open') || !head.firstChild) return;
    const row = head.querySelector('.vrow'), b = Object.assign(document.createElement('button'), { id: 'ar-open', type: 'button', textContent: t(row ? 'open' : 'openHere'), onclick: open });
    if (row) row.insertBefore(b, row.querySelector('#open3d')); else { b.className = 'cta'; head.append(b); }
  };
  addEventListener('popstate', shut);
  new MutationObserver(add).observe(head, { childList: true });
  add();
  const api = { view: null };
  return (app.ar = api);
}
