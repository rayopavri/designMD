/**
 * Finds the next thing standing between a visitor and the page: an age check,
 * cookie banner, country picker, "click to enter" screen or popup.
 *
 * FIND_GATE_SCRIPT runs in the page. It clicks nothing itself: it marks the
 * elements to use with data attributes and returns a small JSON answer, and
 * the live capture (live-capture.ts) then uses them with real mouse and
 * keyboard events, which some gates require.
 *
 *   data-uiux-fill="1985"    type this value
 *   data-uiux-select="US"    choose the option with this value
 *   data-uiux-check          tick this box
 *   data-uiux-gate           click this last
 *
 * It only considers elements a visitor could click now (on screen and on top),
 * and only inside a layer over the page or a screen that is itself the gate,
 * so ordinary page buttons are left alone. Birth dates are always 06/06/1985,
 * which reads the same day-first and month-first.
 *
 * Held in String.raw: no backticks and no dollar sign before a brace.
 */

export type GateKind = 'age' | 'consent' | 'country' | 'enter' | 'popup';

export interface Gate {
  kind: GateKind;
  /** Text of the element to click; '' when Enter is pressed instead. */
  label: string;
  /** Whether an element is marked with data-uiux-gate. */
  click: boolean;
}

export const FIND_GATE_SCRIPT = String.raw`(() => { try {
  var W = window.innerWidth, H = window.innerHeight, VIEW = W * H;
  var MARKS = ['data-uiux-fill', 'data-uiux-select', 'data-uiux-check', 'data-uiux-gate'];
  MARKS.forEach(function (m) { document.querySelectorAll('[' + m + ']').forEach(function (el) { el.removeAttribute(m); }); });

  var AGE = /(legal|drinking|minimum|required) (drinking |purchase |smoking )?age|age (verification|check|gate|restricted)|(verify|confirm) your age|how old are you|(over|least|are you|i am|i'm|aged?) (the age of )?(18|19|20|21)\b|\b(18|19|20|21) ?(\+|years|or (over|older)|and (over|older))|(date|year|month) of birth|birth ?(date|day|year)|when were you born|id,? please|mayor(es)? de (edad|18)|fecha de nacimiento|majeur|[âa]ge l[ée]gal|date de naissance|vollj[äa]hrig|geburts(datum|jahr)|maggiorenne|data di nascita|maior(es)? de (idade|18)|data de nascimento/i;
  var AGE_YES = /^(yes|yep|s[íi]|oui|ja|sim)(?=$|[\s,.!:;-])|^(i am|i'm|i’m|soy|je suis|ich bin|sono|sou) (over|of|above|at least|18|19|20|21|mayor|majeur|[üu]ber|maggiorenne|maior)|^(over )?(18|19|20|21)( ?\+| (or|and) (over|older))|^i (confirm|agree)/i;
  var AGE_GO = /^(enter( (the )?(web)?site| here| now)?|ok(ay)?|confirm|continue|submit|verify( (my )?age)?|proceed|go|let me in|come in|(i )?agree( (and|&) enter)?|entrar|entrer|eintreten|entra|continuar|continuer|weiter|best[äa]tigen|confirmar|confirmer)$/i;
  var NEGATIVE = /^(no|non|nein|n[ãa]o|exit|leave|under|i am under|i'm under|soy menor)\b/i;
  var COOKIE = /cookie|consent|gdpr|tracking technolog|privacy (preferences|settings|choices)/i;
  var COOKIE_REJECT = /^(reject|decline|deny|refuse|disagree)( (all|optional|non-essential))?( cookies)?$|^(use |accept )?(only )?(strictly )?(necessary|essential|required)( cookies)?( only)?$|^continue without accepting$|^(rechazar|refuser|ablehnen|rifiuta|recusar)( .{0,12})?$/i;
  var COOKIE_ACCEPT = /^(accept|allow|agree|i agree|i accept|got it|ok(ay)?|i understand|understood|aceptar|accepter|akzeptieren|accetta|aceitar)( (all|cookies|all cookies|and close|& close|todas?|tout|alle))?!?$/i;
  var COUNTRY = /(choose|select|pick|change|confirm) (your |a |the )?(country|region|location|language|market|territory|store)|where are you (located|from|shopping|visiting)|(it looks like|looks like|it seems) you('|’)?(re| are) (in|visiting|browsing|located)|(elige|selecciona) (tu )?(pa[íi]s|idioma)|choisissez votre (pays|langue)/i;
  var COUNTRY_PICKS = [/^(united states|usa?|u\.s\.a?\.?)\b/i, /^(global|international|worldwide|rest of (the )?world)\b/i, /^(english|en)\b/i, /^united kingdom|^uk\b/i];
  var COUNTRY_GO = /^(continue|confirm|go|enter|ok(ay)?|submit|save|apply|shop now|stay (here|on).{0,30}|continue (to|shopping|on|with).{0,30}|update.{0,20})$/i;
  var ENTER = /^(click|tap|press|scroll)?\s*(to |here to )?(enter|start|begin|explore|discover)( (the )?(web)?(site|experience|story|journey|world))?( (with|without) (sound|audio|music))?$|^(enter|start|continue|play|experience)?\s*(with|without) (sound|audio|music)$|^(sound|audio) (on|off)$|^skip( (the )?intro)?$|^(entrar|entrer|eintreten|entra)$/i;
  var CLOSE = /^(close|dismiss|no,? thanks?( you)?|no thank you|not now|maybe later|not interested|skip|later|cancel|continue (to|browsing).{0,20}|cerrar|fermer|schlie(ß|ss)en|chiudi|fechar|x|×|✕|✖|✗|╳)$|^close\b.{0,20}$/i;

  var norm = function (s) { return String(s || '').replace(/[\[\](){}→›»]/g, ' ').replace(/\s+/g, ' ').trim(); };
  var share = function (el) {
    var r = el.getBoundingClientRect();
    var w = Math.min(r.right, W) - Math.max(r.left, 0), h = Math.min(r.bottom, H) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? (w * h) / VIEW : 0;
  };
  // Visible, on screen, and what a click at its centre would hit.
  var onTop = function (el) {
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    var cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.pointerEvents === 'none') return false;
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.1) return false;
    var hit = document.elementFromPoint(x, y);
    return Boolean(hit && (el === hit || el.contains(hit)));
  };
  // Text without dropdown options: a country list would drown the question.
  var textOf = function (el, max) {
    var out = '', walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && out.length < max) {
      var p = walker.currentNode.parentElement;
      if (p && !p.closest('select,script,style,noscript,template')) out += walker.currentNode.nodeValue + ' ';
    }
    return norm(out);
  };
  // Hover effects often hold the same words two or three times.
  var once = function (t) {
    var m = t.match(/^(.+?)(?: \1)+$/i);
    return m ? m[1] : t;
  };
  var labelOf = function (el) {
    var t = once(norm(el.innerText || el.value || ''));
    if (t) return t.slice(0, 80);
    var img = el.querySelector && el.querySelector('img[alt],svg[aria-label]');
    t = norm(el.getAttribute('aria-label') || el.getAttribute('title') || (img && (img.getAttribute('alt') || img.getAttribute('aria-label'))));
    if (!t && /(^|[-_\s])(close|dismiss)/i.test(el.id + ' ' + (el.getAttribute('class') || ''))) t = 'close';
    return t.slice(0, 80);
  };
  // Some sites put the whole page in one fixed scroller: that is not a layer.
  var isApp = function (el) { return Boolean(el.querySelector('main,footer') || el.matches('main,header,nav')) || textOf(el, 4100).length > 4000; };
  var layerOf = function (el) {
    var found = null;
    for (var n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      var cs = getComputedStyle(n);
      var over = n.matches('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]') || cs.position === 'fixed' ||
        (cs.position === 'absolute' && Number(cs.zIndex) >= 10 && share(n) >= 0.5);
      if (over && !isApp(n)) found = n;
    }
    return found;
  };
  // The closest ancestor (few levels, little text) whose text matches.
  var scopeOf = function (el, re) {
    for (var n = el, i = 0; n && n !== document.documentElement && i < 12; n = n.parentElement, i++) {
      var t = textOf(n, 2100);
      if (t.length > 2000) return null;
      if (re.test(t)) return n;
    }
    return null;
  };
  var pageText = norm(document.body.innerText).length;
  var small = textOf(document.body, 2100).length <= 2000;

  var clickables = [], seen = new Set();
  var consider = function (el) {
    if (seen.has(el) || clickables.length >= 150 || !onTop(el)) return;
    seen.add(el);
    var label = labelOf(el);
    if (label && label.length <= 60) clickables.push({ el: el, label: label, layer: layerOf(el) });
  };
  document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]').forEach(consider);
  // Plain elements made clickable by a script.
  Array.prototype.slice.call(document.querySelectorAll('div,span,p,li,label,svg'), 0, 4000).forEach(function (el) {
    if (el.closest('button,a,[role="button"]') || el.childElementCount > 3) return;
    if (getComputedStyle(el).cursor === 'pointer') consider(el);
  });

  var answer = function (kind, hit, label) {
    if (hit) hit.setAttribute('data-uiux-gate', '');
    return JSON.stringify({ kind: kind, label: label || '', click: Boolean(hit) });
  };
  var pick = function (list, tests) {
    for (var i = 0; i < tests.length; i++) for (var j = 0; j < list.length; j++) if (tests[i].test(list[j].label)) return list[j];
    return null;
  };

  // ── Age check ──
  var fields = Array.prototype.slice.call(document.querySelectorAll('input,select')).filter(function (el) {
    return !/^(hidden|submit|button|radio|checkbox|email|password|search)$/.test(el.type) && onTop(el) && scopeOf(el, AGE);
  });
  var aged = clickables.filter(function (c) {
    if (NEGATIVE.test(c.label)) return false;
    var s = scopeOf(c.el, AGE);
    return Boolean(s && (c.layer || small || fields.length || share(s) >= 0.4));
  });
  var yes = pick(aged, [AGE_YES, AGE_GO]);
  if (yes || fields.length) {
    var hintOf = function (el) {
      var l = el.labels && el.labels[0];
      return [el.getAttribute('placeholder'), el.name, el.id, el.getAttribute('aria-label'), l && l.innerText, el.getAttribute('autocomplete')].join(' ');
    };
    var singles = fields.filter(function (el) { return el.tagName === 'INPUT' && el.maxLength === 1; });
    var digits = singles.length === 4 ? '1985' : singles.length === 6 ? '060685' : singles.length === 8 ? (/^y/i.test(singles[0].placeholder || '') ? '19850606' : '06061985') : '';
    singles.forEach(function (el, i) { if (digits) el.setAttribute('data-uiux-fill', digits[i]); });
    fields.forEach(function (el) {
      if (digits && singles.indexOf(el) >= 0) return;
      var hint = hintOf(el), v = '';
      if (el.tagName === 'SELECT') {
        var options = Array.prototype.slice.call(el.options);
        var want = options.find(function (o) { return norm(o.text) === '1985'; }) ||
          (/month|\bmm\b|\bmes\b|mois|monat/i.test(hint) || options.some(function (o) { return /^june?\b/i.test(norm(o.text)); })
            ? options.find(function (o) { return /^(june?|0?6)\b/i.test(norm(o.text)); })
            : /\bday|\bdd\b|d[íi]a|jour|\btag\b/i.test(hint) ? options.find(function (o) { return /^0?6$/.test(norm(o.text)); }) : null);
        var chosen = el.options[el.selectedIndex];
        if (!want && (!chosen || !chosen.value || chosen.disabled)) want = options.find(function (o) { return COUNTRY_PICKS[0].test(norm(o.text)); });
        if (want) el.setAttribute('data-uiux-select', want.value);
        return;
      }
      if (el.type === 'date') v = '1985-06-06';
      else if (el.type === 'month') v = '1985-06';
      else if (/y{2,4}\W+m{1,2}\W+d{1,2}/i.test(hint)) v = '1985/06/06';
      else if (/[dm]{1,2}\W+[dm]{1,2}\W+yyyy|date of birth|birth ?date|\bdob\b/i.test(hint) && !/^(yyyy|mm|dd)$/i.test(el.placeholder || '')) v = '06/06/1985';
      else if (/yyyy|year|a[ñn]o|ann[ée]e|jahr|\banno\b/i.test(hint)) v = '1985';
      else if (/^yy$/i.test(el.placeholder || '')) v = '85';
      else if (/\bmm\b|month|\bmes\b|mois|monat|mese|\bdd\b|\bday|d[íi]a|jour|\btag\b|giorno/i.test(hint)) v = '06';
      else if (/\bage\b|how old|edad/i.test(hint)) v = '41';
      if (v) el.setAttribute('data-uiux-fill', v);
    });
    var scope = scopeOf(yes ? yes.el : fields[0], AGE);
    if (scope) scope.querySelectorAll('input[type="checkbox"]').forEach(function (el) {
      var box = el.closest('label') || (el.labels && el.labels[0]) || el.parentElement;
      var t = box ? textOf(box, 300) : '';
      if (!el.checked && (AGE.test(t) || /agree|terms|confirm/i.test(t)) && !/newsletter|marketing|offers|email|remember/i.test(t)) el.setAttribute('data-uiux-check', '');
    });
    if (yes || document.querySelector('[data-uiux-fill],[data-uiux-select]')) return answer('age', yes && yes.el, yes && yes.label);
  }

  // ── Cookie banner: refuse when one click does it, otherwise accept ──
  var cookie = pick(clickables.filter(function (c) { return c.layer && scopeOf(c.el, COOKIE); }), [COOKIE_REJECT, COOKIE_ACCEPT]);
  if (cookie) return answer('consent', cookie.el, cookie.label);

  // ── Country or language picker ──
  var places = clickables.filter(function (c) {
    return (c.layer && share(c.layer) >= 0.08 && COUNTRY.test(textOf(c.layer, 4000))) || (small && scopeOf(c.el, COUNTRY));
  });
  if (places.length) {
    var root = places[0].layer || document.body;
    var list = Array.prototype.slice.call(root.querySelectorAll('select')).filter(onTop)[0];
    var go = pick(places, [COUNTRY_GO]);
    if (list && go) {
      var opts = Array.prototype.slice.call(list.options), opt = null;
      COUNTRY_PICKS.forEach(function (re) { opt = opt || opts.find(function (o) { return re.test(norm(o.text)); }); });
      if (opt) list.setAttribute('data-uiux-select', opt.value);
      return answer('country', go.el, go.label);
    }
    var place = pick(places, COUNTRY_PICKS) || go;
    if (place) return answer('country', place.el, place.label);
  }

  // ── "Click to enter" screen ──
  var doors = clickables.filter(function (c) {
    return (c.layer && share(c.layer) >= 0.5) || pageText < 600 || /sound|audio|music|intro/i.test(c.label);
  });
  var door = pick(doors.filter(function (c) { return /without|off$|skip/i.test(c.label); }), [ENTER]) || pick(doors, [ENTER]);
  if (door && !(door.el.href && door.el.origin !== location.origin)) return answer('enter', door.el, door.label);

  // ── Any other popup with a way to close it ──
  var closer = pick(clickables.filter(function (c) {
    if (!c.layer) return false;
    var s = share(c.layer);
    return s >= 0.3 || (s >= 0.06 && (c.layer.matches('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]') ||
      /modal|popup|pop-up|newsletter|overlay|promo|drawer|toast|banner/i.test(c.layer.id + ' ' + (c.layer.getAttribute('class') || ''))));
  }), [CLOSE]);
  if (closer) return answer('popup', closer.el, closer.label);
  return '';
} catch (e) { return ''; } })()`;

/**
 * Last resort, before the last frame only: hides a full-screen loader that is
 * still there although the page behind it has content. Its own script failed
 * (larevoltosa.es answers a burst of requests with 429, which breaks it), so
 * no wait would remove it. Returns whether it hid one.
 */
export const HIDE_STUCK_LOADER_SCRIPT = String.raw`(() => { try {
  if (document.body.innerText.trim().length < 300) return false;
  var VIEW = window.innerWidth * window.innerHeight, hid = false;
  var named = '[class*="preload" i],[id*="preload" i],[class*="loader" i],[id*="loader" i],[class*="loading" i],[id*="loading" i],[class*="splash" i],[id*="splash" i]';
  document.querySelectorAll(named).forEach(function (el) {
    if (el === document.body || el === document.documentElement || el.querySelector('main,footer')) return;
    var cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.1) return;
    if (r.top > 5 || r.left > 5 || r.width * Math.min(r.height, window.innerHeight) < VIEW * 0.9) return;
    if (el.innerText.trim().length > 200) return;
    el.style.setProperty('display', 'none', 'important');
    hid = true;
  });
  return hid;
} catch (e) { return false; } })()`;

const KINDS = new Set<string>(['age', 'consent', 'country', 'enter', 'popup']);

/** Reads the script's answer; null when nothing is in the way. */
export function parseGate(value: unknown): Gate | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const o = JSON.parse(value) as { kind?: unknown; label?: unknown; click?: unknown };
    if (typeof o.kind !== 'string' || !KINDS.has(o.kind)) return null;
    return {
      kind: o.kind as GateKind,
      label: typeof o.label === 'string' ? o.label.slice(0, 80) : '',
      click: o.click === true,
    };
  } catch {
    return null;
  }
}
