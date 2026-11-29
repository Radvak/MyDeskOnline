/* ═══════════════════════════════════════════════════════════
   RÉVISIONS : COURS (première découverte, avant les cartes)
   - Des leçons rédigées, classées par matière puis par chapitre.
   - Lecture complète ou « express » (l'essentiel seulement), écoute,
     passages « pas clair », modification directe dans l'app.
   - Les nouvelles cartes liées à une leçon (paquet + tags) restent
     bloquées tant que la leçon n'est pas marquée lue.
   - Stockage : appData.anki.lessons (liste d'objets à id, fusionnée
     par la synchro comme le reste des données de l'onglet).
   ═══════════════════════════════════════════════════════════ */

const COURS_UI_KEY = 'mydesk-cours-ui';
const COURS_POS_KEY = 'mydesk-cours-pos';
const COURS_WPM = 160; // vitesse de lecture d'un cours découvert pour la première fois

// Encadrés : une ligne « > 🔑 … » ouvre un encadré, les lignes « > … »
// suivantes le prolongent. `express` : visible aussi en lecture express.
const COURS_BOXES = [
  { icon: '🧭', kind: 'map', label: 'Où on en est', express: false },
  { icon: '🔑', kind: 'key', label: 'À savoir', express: true },
  { icon: '⚖️', kind: 'case', label: 'Jurisprudence', express: true },
  { icon: '🔀', kind: 'diff', label: 'Ne pas confondre', express: true },
  { icon: '💡', kind: 'example', label: 'Exemple', express: false },
  { icon: '⚠️', kind: 'trap', label: 'Attention', express: true }
];

const COURS_FORMAT_EXAMPLE = `Matière: Droit administratif des biens
Chapitre: 3 - Le régime de la domanialité publique
Titre: L'inaliénabilité
Paquet: DAB
Tags: Chap 3
Ordre: 310

> 🧭 À quoi sert cette leçon.

## Le principe
Texte du cours, avec des mots en **gras**.

> 🔑 **Inaliénabilité** : interdiction de vendre un bien du domaine public.

## L'essentiel
- Ce qu'il faut retenir`;

let coursUi = { view: 'home', subject: '', lessonId: '', editing: null, draft: null, flash: '' };
let coursPrefs = { express: false, scale: 1, last: '' };
let coursDirty = false;
let coursVoice = null;
let coursScrollTimer = null;

/* ── Données ───────────────────────────────────────────────── */

function coursLessons() {
  if (!ankiIsObject(appData.anki)) appData.anki = {};
  if (!Array.isArray(appData.anki.lessons)) appData.anki.lessons = [];
  return appData.anki.lessons;
}

function coursSort(a, b) {
  return (a.order || 0) - (b.order || 0) || fichesNatural(a.chapter, b.chapter) || (a.created || 0) - (b.created || 0);
}

// [[matière, leçons triées]], dans l'ordre des numéros « Ordre ».
function coursSubjects() {
  const map = new Map();
  coursLessons().slice().sort(coursSort).forEach((lesson) => {
    if (!map.has(lesson.subject)) map.set(lesson.subject, []);
    map.get(lesson.subject).push(lesson);
  });
  return Array.from(map);
}

function coursSubjectLessons(subject) {
  return coursLessons().filter((lesson) => lesson.subject === subject).sort(coursSort);
}

function coursById(id) {
  return coursLessons().find((lesson) => lesson.id === id) || null;
}

function coursKey(lesson) {
  return [lesson.subject, lesson.chapter, lesson.title].map((part) => String(part).trim().toLowerCase()).join('\u0001');
}

// Leçons séparées par une ligne « === » ; en tête : Matière, Chapitre,
// Titre, Paquet, Tags (séparés par des virgules), Ordre, Réf. Matière,
// chapitre et paquet se retiennent d'une leçon à la suivante, les tags
// jusqu'au changement de chapitre.
function coursParse(text) {
  const blocks = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/^[ \t]*={3,}[ \t]*$/m);
  const out = [];
  let subject = '';
  let chapter = '';
  let deck = '';
  let tags = [];
  blocks.forEach((block) => {
    let title = '';
    let ref = '';
    let order = 0;
    let started = false;
    const lines = [];
    block.split('\n').forEach((line) => {
      if (!started) {
        const meta = line.match(/^\s*(mati[eè]re|chapitre|titre|paquet|tags|ordre|r[eé]f)\s*[:：]\s*(.*)$/i);
        if (meta) {
          const key = meta[1].toLowerCase().replace(/[eè]/g, 'e').replace('é', 'e');
          const value = meta[2].trim();
          if (key === 'matiere') subject = value;
          else if (key === 'chapitre') {
            if (value !== chapter) tags = [];
            chapter = value;
          } else if (key === 'titre') title = value;
          else if (key === 'paquet') deck = value;
          else if (key === 'tags') tags = value.split(',').map((tag) => tag.trim()).filter(Boolean);
          else if (key === 'ordre') order = Number(value) || 0;
          else ref = value;
          return;
        }
        if (!line.trim()) return;
        started = true;
      }
      lines.push(line);
    });
    const body = lines.join('\n').replace(/\s+$/, '');
    if (!title || !body) return;
    out.push({ subject: subject || 'Sans matière', chapter: chapter || 'Sans chapitre', title, deck, tags: tags.slice(), order, ref, body });
  });
  return out;
}

function coursSerialize(lessons) {
  return lessons
    .slice()
    .sort(coursSort)
    .map((l) => {
      const head = [`Matière: ${l.subject}`, `Chapitre: ${l.chapter}`, `Titre: ${l.title}`, `Paquet: ${l.deck || ''}`, `Tags: ${(l.tags || []).join(', ')}`, `Ordre: ${l.order || 0}`];
      if (l.ref) head.push(`Réf: ${l.ref}`);
      return `${head.join('\n')}\n\n${l.body}\n`;
    })
    .join('\n===\n');
}

/* ── Cartes bloquées ───────────────────────────────────────── */

function coursSpec(lesson) {
  return lesson.deck && Array.isArray(lesson.tags) && lesson.tags.length ? { deck: lesson.deck, tags: lesson.tags } : null;
}

// note → bool : la carte attend qu'une leçon soit lue (null : rien de bloqué).
function coursLockMatcher() {
  if (!appData.anki || !Array.isArray(appData.anki.lessons)) return null;
  const specs = appData.anki.lessons.filter((lesson) => !lesson.readAt).map(coursSpec).filter(Boolean);
  return specs.length ? ankiSelMatcher(ankiPlanSel(specs)) : null;
}

// Leçons non lues qui retiennent des cartes de la sélection { deckId: [tagIds] }.
function coursPendingFor(sel) {
  if (!sel) return [];
  return coursLessons()
    .slice()
    .sort(coursSort)
    .filter((lesson) => {
      const spec = !lesson.readAt && coursSpec(lesson);
      if (!spec) return false;
      return Object.entries(ankiPlanSel([spec])).some(([deckId, tags]) => {
        const wanted = sel[deckId];
        return wanted && (!wanted.length || tags.some((tag) => wanted.includes(tag)));
      });
    });
}

// Nouvelles cartes actuellement bloquées (toutes leçons confondues).
function coursLockedCount() {
  const match = coursLockMatcher();
  if (!match) return 0;
  const notes = ankiNoteMap();
  return (appData.anki.cards || []).filter((card) => {
    const note = notes.get(card.noteId);
    return !card.suspended && card.state === ANKI_STATE.NEW && note && match(note);
  }).length;
}

// Ce que donnerait « lue » sur cette leçon : cartes débloquées tout de suite,
// sinon nombre d'autres leçons qui retiennent les mêmes cartes.
function coursUnlock(lesson) {
  const spec = !lesson.readAt && coursSpec(lesson);
  if (!spec) return { cards: 0, waiting: 0 };
  const before = coursLockedCount();
  lesson.readAt = 1;
  const cards = before - coursLockedCount();
  delete lesson.readAt;
  const mine = Object.entries(ankiPlanSel([spec]));
  const waiting = cards ? 0 : coursPendingFor(Object.fromEntries(mine)).filter((other) => other.id !== lesson.id).length;
  return { cards, waiting: mine.length ? waiting : 0 };
}

/* ── Texte d'une leçon ─────────────────────────────────────── */

// Découpe en sections « ## » ; join('\n') des textes redonne le corps exact.
function coursSections(body) {
  const sections = [];
  String(body).split('\n').forEach((line) => {
    const heading = line.match(/^##[ \t]+(.*)$/);
    if (heading || !sections.length) sections.push({ title: heading ? heading[1].trim() : '', lines: [] });
    sections[sections.length - 1].lines.push(line);
  });
  return sections.map((section) => ({ title: section.title, text: section.lines.join('\n') }));
}

function coursPlainTitle(title) {
  return String(title).replace(/\*\*?|\[\+\]|\[\?\]/g, '').trim();
}

function coursBoxStart(text) {
  const clean = text.replace(/️/g, '');
  const box = COURS_BOXES.find((item) => clean.startsWith(item.icon.replace(/️/g, '')));
  return box ? { box, rest: clean.slice(box.icon.replace(/️/g, '').length).trim() } : null;
}

function coursRenderChunks(root, text) {
  let plain = [];
  let box = null;
  const flushPlain = () => {
    if (plain.some((line) => line.trim())) {
      const prose = ankiEl('div', 'cours-prose');
      fichesBuildBody(prose, plain.join('\n'));
      root.appendChild(prose);
    }
    plain = [];
  };
  const flushBox = () => {
    if (!box) return;
    const el = ankiEl('aside', `cours-box cours-box--${box.type.kind}${box.type.express ? '' : ' cours-box--detail'}`);
    el.appendChild(ankiEl('p', 'cours-box__label', `${box.type.icon} ${box.type.label}`));
    const content = ankiEl('div', 'cours-box__body');
    fichesBuildBody(content, box.lines.join('\n'));
    el.appendChild(content);
    root.appendChild(el);
    box = null;
  };
  text.split('\n').forEach((line) => {
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (!quote) {
      flushBox();
      plain.push(line);
      return;
    }
    const start = coursBoxStart(quote[1].trim());
    if (start || !box) {
      flushPlain();
      flushBox();
      box = { type: start ? start.box : COURS_BOXES[1], lines: [] };
      box.lines.push(start ? start.rest : quote[1]);
    } else {
      box.lines.push(quote[1]);
    }
  });
  flushBox();
  flushPlain();
}

// [+] ajout hors de tes notes, [?] note à vérifier.
function coursMarkBadges(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = [];
  while (walker.nextNode()) if (/\[[+?]\]/.test(walker.currentNode.nodeValue)) found.push(walker.currentNode);
  found.forEach((node) => {
    const fragment = document.createDocumentFragment();
    node.nodeValue.split(/(\[[+?]\])/).forEach((part) => {
      if (part === '[+]' || part === '[?]') {
        const badge = ankiEl('span', `cours-badge${part === '[?]' ? ' cours-badge--check' : ''}`, part === '[+]' ? '＋ ajout' : '? à vérifier');
        badge.title = part === '[+]' ? 'Ajouté : absent de tes notes' : 'Ta note semble inexacte ou incomplète : à vérifier';
        fragment.appendChild(badge);
      } else if (part) {
        fragment.appendChild(document.createTextNode(part));
      }
    });
    node.replaceWith(fragment);
  });
}

function coursRenderText(root, text) {
  const lines = String(text).split('\n');
  const heading = lines[0] && lines[0].match(/^##[ \t]+(.*)$/);
  if (heading) {
    const title = ankiEl('h3', 'cours-h');
    fichesInline(title, heading[1].trim());
    root.appendChild(title);
    lines.shift();
  }
  coursRenderChunks(root, lines.join('\n'));
  coursMarkBadges(root);
}

function coursMinutes(body, express) {
  let text = String(body);
  if (express) {
    const holder = ankiEl('div');
    coursSections(body).forEach((section) => {
      const part = ankiEl('div');
      coursRenderText(part, section.text);
      if (!coursIsRecap(section.title)) {
        part.querySelectorAll('.cours-box--detail, .cours-prose .fiche-sec__body > :not(.fiche-table-wrap)').forEach((el) => el.remove());
      }
      holder.appendChild(part);
    });
    holder.querySelectorAll('p, li, td, th, h3, h4').forEach((el) => el.append(' '));
    text = holder.textContent;
  }
  const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return Math.max(1, Math.round(words / COURS_WPM));
}

function coursIsRecap(title) {
  return /^l.essentiel/i.test(coursPlainTitle(title));
}

/* ── Navigation ────────────────────────────────────────────── */

function coursSavePrefs() {
  try {
    localStorage.setItem(COURS_UI_KEY, JSON.stringify({ view: coursUi.view, subject: coursUi.subject, lessonId: coursUi.lessonId, ...coursPrefs }));
  } catch (error) {
    // stockage indisponible : rien à retenir
  }
}

function coursRestoreUi() {
  try {
    const ui = JSON.parse(localStorage.getItem(COURS_UI_KEY) || 'null');
    if (!ui) return;
    if (['home', 'subject', 'lesson'].includes(ui.view)) coursUi.view = ui.view;
    coursUi.subject = typeof ui.subject === 'string' ? ui.subject : '';
    coursUi.lessonId = typeof ui.lessonId === 'string' ? ui.lessonId : '';
    coursPrefs = { express: Boolean(ui.express), scale: Number(ui.scale) || 1, last: typeof ui.last === 'string' ? ui.last : '' };
  } catch (error) {
    // données illisibles : on repart de l'accueil
  }
}

function coursPositions() {
  try {
    return JSON.parse(localStorage.getItem(COURS_POS_KEY) || '{}') || {};
  } catch (error) {
    return {};
  }
}

function coursSetPosition(id, index) {
  try {
    const positions = coursPositions();
    positions[id] = index;
    localStorage.setItem(COURS_POS_KEY, JSON.stringify(positions));
  } catch (error) {
    // stockage indisponible
  }
}

function coursTrackScroll() {
  if (coursScrollTimer) return;
  coursScrollTimer = setTimeout(() => {
    coursScrollTimer = null;
    if (fichesMode !== 'cours' || coursUi.view !== 'lesson' || !fichesIsActive()) return;
    const sections = Array.from(document.querySelectorAll('#cours-main .cours-section'));
    if (!sections.length || sections[0].getBoundingClientRect().top > 200) return;
    let index = 0;
    sections.forEach((section, i) => {
      if (section.getBoundingClientRect().top < window.innerHeight * 0.4) index = i;
    });
    coursSetPosition(coursUi.lessonId, index);
  }, 400);
}

function coursLeaveEdit() {
  if (!coursDirty) return true;
  if (!window.confirm('Abandonner les modifications non enregistrées ?')) return false;
  coursDirty = false;
  return true;
}

function coursGo(view, patch = {}) {
  if (!coursLeaveEdit()) return;
  coursUi = { ...coursUi, editing: null, ...patch, view };
  coursRender();
  const panel = document.getElementById('anki');
  if (panel) panel.scrollIntoView({ block: 'start' });
}

function coursOpen(id) {
  const lesson = coursById(id);
  if (!lesson) return;
  if (fichesMode !== 'cours') {
    fichesMode = 'cours';
    fichesSaveUi();
    fichesApplyMode();
  }
  coursGo('lesson', { lessonId: id, subject: lesson.subject });
}

// Appelé par renderAnki (synchro…) : jamais pendant une saisie ou une écoute.
function coursRefresh() {
  if (fichesMode !== 'cours' || coursUi.editing !== null || coursVoice || !['home', 'subject', 'lesson'].includes(coursUi.view)) return;
  coursRender();
}

function coursRender() {
  const main = document.getElementById('cours-main');
  if (!main) return;
  coursStopVoice();
  main.innerHTML = '';
  coursDirty = false;
  if (coursUi.view === 'lesson' && !coursById(coursUi.lessonId)) coursUi.view = 'subject';
  if (coursUi.view === 'subject' && !coursSubjectLessons(coursUi.subject).length) coursUi.view = 'home';
  const views = {
    home: coursRenderHome,
    subject: coursRenderSubject,
    lesson: coursRenderLesson,
    edit: coursRenderEdit,
    import: coursRenderImport
  };
  (views[coursUi.view] || coursRenderHome)(main);
  coursSavePrefs();
}

function coursFlash(main) {
  if (!coursUi.flash) return;
  main.appendChild(ankiEl('p', 'anki-status anki-status--info fiches-flash', coursUi.flash));
  coursUi.flash = '';
}

/* ── Accueil ───────────────────────────────────────────────── */

// Prochaine leçon conseillée : d'abord celles du programme du jour, sinon la
// dernière ouverte si elle n'est pas finie, sinon la première non lue.
function coursNext() {
  const session = typeof ankiPlanSession === 'function' ? ankiPlanSession() : null;
  const planned = session ? coursPendingFor(session.newSel) : [];
  const last = coursById(coursPrefs.last);
  if (planned.length) return { lesson: planned.includes(last) ? last : planned[0], why: `Au programme jusqu’à aujourd’hui · ${planned.length} leçon(s) à lire` };
  if (last && !last.readAt) return { lesson: last, why: 'Tu en étais là' };
  const first = coursSubjects().flatMap(([, list]) => list).find((lesson) => !lesson.readAt);
  return first ? { lesson: first, why: 'Prochaine leçon' } : null;
}

function coursProgressBar(done, total) {
  const bar = ankiEl('span', 'fiches-bar');
  const fill = ankiEl('span', 'fiches-bar__fill');
  fill.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
  bar.appendChild(fill);
  return bar;
}

function coursRenderHome(main) {
  coursFlash(main);
  const buttons = [
    ankiButton('anki-btn anki-btn--ghost', '＋ Nouvelle leçon', () => coursGo('edit', { lessonId: '' })),
    ankiButton('anki-btn', '📥 Importer', () => coursGo('import', { draft: null }))
  ];
  if (coursLessons().length) buttons.unshift(ankiButton('anki-btn anki-btn--ghost', '💾 Exporter', coursExport, 'Télécharger toutes les leçons, avec tes modifications'));
  fichesHead(main, 'Cours', buttons);
  const subjects = coursSubjects();
  if (!subjects.length) {
    const card = ankiEl('div', 'anki-card');
    card.appendChild(ankiEl('p', 'anki-muted', 'Aucune leçon pour l’instant. Importe un fichier .txt de cours (je les prépare à partir de tes notes) ou écris-en une.'));
    main.appendChild(card);
    return;
  }

  const next = coursNext();
  if (next) {
    const hero = ankiEl('button', 'cours-next');
    hero.type = 'button';
    hero.appendChild(ankiEl('span', 'cours-next__why', next.why));
    hero.appendChild(ankiEl('strong', 'cours-next__title', `▶ ${next.lesson.title}`));
    hero.appendChild(ankiEl('span', 'cours-next__meta', `${next.lesson.subject} · ${next.lesson.chapter} · ≈ ${coursMinutes(next.lesson.body, coursPrefs.express)} min`));
    hero.addEventListener('click', () => coursOpen(next.lesson.id));
    main.appendChild(hero);
  }

  const grid = ankiEl('div', 'fiches-grid');
  subjects.forEach(([subject, lessons]) => {
    const done = lessons.filter((lesson) => lesson.readAt).length;
    const left = lessons.filter((lesson) => !lesson.readAt).reduce((sum, lesson) => sum + coursMinutes(lesson.body), 0);
    const tile = ankiEl('button', 'fiches-subject');
    tile.type = 'button';
    tile.style.setProperty('--h', fichesHue(subject));
    tile.appendChild(ankiEl('strong', 'fiches-subject__name', subject));
    tile.appendChild(ankiEl('span', 'fiches-subject__meta', `${done}/${lessons.length} leçon${lessons.length > 1 ? 's' : ''} lue${done > 1 ? 's' : ''}`));
    tile.appendChild(coursProgressBar(done, lessons.length));
    tile.appendChild(ankiEl('span', 'fiches-subject__meta', left ? `≈ ${coursDuration(left)} de lecture restante` : '✓ Tout lu'));
    tile.addEventListener('click', () => coursGo('subject', { subject }));
    grid.appendChild(tile);
  });
  main.appendChild(grid);
  coursRenderUnclear(main);
}

function coursDuration(minutes) {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

// Passages marqués « pas clair » : à copier pour les faire réexpliquer.
function coursUnclearList() {
  return coursLessons()
    .slice()
    .sort(coursSort)
    .flatMap((lesson) => {
      const sections = coursSections(lesson.body);
      return (lesson.unclear || []).map((title) => {
        const section = sections.find((item) => item.title === title);
        return section ? { lesson, title, text: section.text } : null;
      });
    })
    .filter(Boolean);
}

function coursRenderUnclear(main) {
  const list = coursUnclearList();
  if (!list.length) return;
  const card = ankiEl('div', 'anki-card cours-unclear');
  card.appendChild(ankiEl('h3', 'anki-title', `❓ Pas clair (${list.length})`));
  const ul = ankiEl('ul', 'cours-unclear__list');
  list.forEach((item) => {
    const li = ankiEl('li');
    li.appendChild(ankiButton('cours-link', `${item.lesson.subject} › ${item.lesson.title} › ${coursPlainTitle(item.title) || 'Début'}`, () => coursOpen(item.lesson.id)));
    ul.appendChild(li);
  });
  card.appendChild(ul);
  const copy = ankiButton('anki-btn', '📋 Copier pour demander une réexplication', async () => {
    const text = `Réexplique-moi plus simplement ces passages de mon cours :\n\n${list.map((item) => `### ${item.lesson.subject} — ${item.lesson.title}\n${item.text}`).join('\n\n')}`;
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = '✓ Copié';
    } catch (error) {
      copy.textContent = 'Copie impossible';
    }
  });
  card.appendChild(copy);
  main.appendChild(card);
}

function coursExport() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([coursSerialize(coursLessons())], { type: 'text/plain;charset=utf-8' }));
  link.download = `mydesk-cours-${toISODateString(new Date())}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ── Une matière : leçons par chapitre ─────────────────────── */

function coursRenderSubject(main) {
  const subject = coursUi.subject;
  const lessons = coursSubjectLessons(subject);
  coursFlash(main);
  const wrap = ankiEl('div', 'fiches-subjectview');
  wrap.style.setProperty('--h', fichesHue(subject));
  main.appendChild(wrap);
  fichesHead(wrap, subject, [
    ankiButton('anki-btn anki-btn--ghost', '← Matières', () => coursGo('home', { subject: '' })),
    ankiButton('anki-btn anki-btn--ghost', '🗑 Supprimer la matière', () => coursDelete(lessons, `la matière « ${subject} » et ses ${lessons.length} leçon(s)`)),
    ankiButton('anki-btn', '📥 Importer', () => coursGo('import', { draft: null }))
  ]);
  fichesChapters(lessons).sort((a, b) => coursSort(a[1][0], b[1][0])).forEach(([chapter, list]) => {
    const block = ankiEl('section', 'fiches-chapter');
    block.appendChild(ankiEl('h3', 'fiches-chapter__title', chapter));
    const rows = ankiEl('div', 'cours-rows');
    list.sort(coursSort).forEach((lesson) => {
      const row = ankiEl('button', `cours-row${lesson.readAt ? ' is-done' : ''}`);
      row.type = 'button';
      row.appendChild(ankiEl('span', 'cours-row__state', lesson.readAt ? '✓' : '○'));
      row.appendChild(ankiEl('strong', 'cours-row__title', lesson.title));
      row.appendChild(ankiEl('span', 'cours-row__meta', `≈ ${coursMinutes(lesson.body, coursPrefs.express)} min`));
      row.addEventListener('click', () => coursOpen(lesson.id));
      rows.appendChild(row);
    });
    block.appendChild(rows);
    wrap.appendChild(block);
  });
}

function coursDelete(lessons, label) {
  if (!lessons.length || !window.confirm(`Supprimer ${label} ? Cette action est définitive.`)) return;
  const ids = new Set(lessons.map((lesson) => lesson.id));
  appData.anki.lessons = coursLessons().filter((lesson) => !ids.has(lesson.id));
  ankiMarkDelete();
  saveData();
  coursDirty = false;
  coursGo('subject', { flash: `${ids.size} leçon(s) supprimée(s).` });
}

/* ── Lire une leçon ────────────────────────────────────────── */

function coursRenderLesson(main) {
  const lesson = coursById(coursUi.lessonId);
  const order = coursSubjectLessons(lesson.subject);
  const index = order.findIndex((item) => item.id === lesson.id);
  coursPrefs.last = lesson.id;
  coursFlash(main);
  const wrap = ankiEl('div', 'cours-lesson');
  wrap.style.setProperty('--h', fichesHue(lesson.subject));
  wrap.style.setProperty('--scale', coursPrefs.scale);
  wrap.classList.toggle('cours-express', coursPrefs.express);
  main.appendChild(wrap);

  const bar = ankiEl('div', 'fiches-toolbar');
  bar.appendChild(ankiButton('anki-btn anki-btn--ghost', `← ${lesson.subject}`, () => coursGo('subject', { subject: lesson.subject })));
  const prev = ankiButton('anki-btn anki-btn--ghost', '‹', () => coursOpen(order[index - 1].id), 'Leçon précédente');
  prev.disabled = index <= 0;
  const next = ankiButton('anki-btn anki-btn--ghost', '›', () => coursOpen(order[index + 1].id), 'Leçon suivante');
  next.disabled = index >= order.length - 1;
  bar.append(prev, next, ankiEl('span', 'fiches-counter', `${index + 1}/${order.length}`), ankiEl('span', 'fiches-spacer'));

  const depth = ankiEl('div', 'cours-depth');
  [
    [false, 'Complet'],
    [true, '⚡ Express']
  ].forEach(([express, label]) => {
    const button = ankiButton(`cours-depth__btn${coursPrefs.express === express ? ' active' : ''}`, label, () => {
      if (!coursLeaveEdit()) return;
      coursPrefs.express = express;
      coursUi.editing = null;
      coursRender();
    }, express ? 'Seulement les encadrés, les tableaux et l’essentiel' : 'Tout le cours');
    button.setAttribute('aria-pressed', String(coursPrefs.express === express));
    depth.appendChild(button);
  });
  bar.appendChild(depth);
  const zoom = (step) => {
    coursPrefs.scale = Math.min(1.5, Math.max(0.85, Math.round((coursPrefs.scale + step) * 100) / 100));
    wrap.style.setProperty('--scale', coursPrefs.scale);
    coursSavePrefs();
  };
  bar.appendChild(ankiButton('anki-btn anki-btn--ghost', 'A−', () => zoom(-0.1), 'Texte plus petit'));
  bar.appendChild(ankiButton('anki-btn anki-btn--ghost', 'A+', () => zoom(0.1), 'Texte plus grand'));
  const listen = ankiButton('anki-btn anki-btn--ghost cours-listen', '🔊 Écouter', () => {
    if (coursVoice) coursStopVoice();
    else coursSpeak(paper, listen);
  });
  if (!('speechSynthesis' in window)) listen.hidden = true;
  bar.appendChild(listen);
  wrap.appendChild(bar);

  const paper = ankiEl('article', 'fiches-paper cours-paper');
  paper.appendChild(ankiEl('p', 'fiches-crumb', `${lesson.subject}  ›  ${lesson.chapter}`));
  paper.appendChild(ankiEl('h2', 'fiches-paper__title', lesson.title));
  paper.appendChild(ankiEl('p', 'cours-time', `≈ ${coursMinutes(lesson.body, coursPrefs.express)} min de lecture${lesson.readAt ? ' · ✓ lue' : ''}`));

  const sections = coursSections(lesson.body);
  const toc = ankiEl('nav', 'cours-toc');
  const blocks = [];
  const goToSection = (i) => blocks[i].scrollIntoView({ behavior: 'smooth', block: 'start' });
  sections.forEach((section, i) => {
    if (section.title) toc.appendChild(ankiButton('cours-toc__item', coursPlainTitle(section.title), () => goToSection(i)));
  });
  const saved = coursPositions()[lesson.id];
  if (!lesson.readAt && saved > 0 && saved < sections.length) {
    paper.appendChild(ankiButton('anki-btn cours-resume', `↓ Reprendre à « ${coursPlainTitle(sections[saved].title)} »`, () => goToSection(saved)));
  }
  if (toc.childElementCount > 1) paper.appendChild(toc);

  sections.forEach((section, i) => {
    const block = ankiEl('section', `cours-section${coursIsRecap(section.title) ? ' cours-section--recap' : ''}`);
    blocks.push(block);
    if (coursUi.editing === i) {
      coursSectionForm(block, lesson, i, section.text);
    } else {
      const content = ankiEl('div', 'fiches-content cours-content');
      coursRenderText(content, section.text);
      const tools = ankiEl('div', 'cours-section__tools');
      const unclear = (lesson.unclear || []).includes(section.title);
      const flag = ankiButton(`cours-tool${unclear ? ' active' : ''}`, unclear ? '❓ Marqué pas clair' : '❓ Pas clair', () => {
        const list = new Set(lesson.unclear || []);
        const on = !list.delete(section.title);
        if (on) list.add(section.title);
        lesson.unclear = Array.from(list);
        saveData();
        flag.classList.toggle('active', on);
        flag.textContent = on ? '❓ Marqué pas clair' : '❓ Pas clair';
        block.classList.toggle('is-unclear', on);
      });
      tools.appendChild(flag);
      tools.appendChild(ankiButton('cours-tool', '✏️ Modifier', () => {
        if (!coursLeaveEdit()) return;
        coursUi.editing = i;
        coursRender();
        const target = document.querySelectorAll('#cours-main .cours-section')[i];
        if (target) target.scrollIntoView({ block: 'start' });
      }, 'Modifier cette partie'));
      block.classList.toggle('is-unclear', unclear);
      block.append(content, tools);
    }
    paper.appendChild(block);
  });
  wrap.appendChild(paper);

  const footer = ankiEl('div', 'cours-footer');
  const unlock = coursUnlock(lesson);
  const following = order.slice(index + 1).find((item) => !item.readAt);
  if (!lesson.readAt) {
    footer.appendChild(ankiButton('anki-btn anki-btn--big', following ? '✓ J’ai compris, leçon suivante' : '✓ J’ai compris', () => {
      if (!coursLeaveEdit()) return;
      lesson.readAt = Date.now();
      saveData();
      const flash = unlock.cards ? `🔓 ${unlock.cards} nouvelle(s) carte(s) débloquée(s).` : '✓ Leçon marquée lue.';
      if (following) {
        coursOpen(following.id);
        coursUi.flash = flash;
        coursRender();
      } else coursGo('subject', { subject: lesson.subject, flash });
    }));
    if (unlock.cards) footer.appendChild(ankiEl('p', 'anki-hint', `🔓 Débloque ${unlock.cards} nouvelle(s) carte(s).`));
    else if (unlock.waiting) footer.appendChild(ankiEl('p', 'anki-hint', `🔒 Cartes débloquées après encore ${unlock.waiting} autre(s) leçon(s) liée(s).`));
  } else if (following) {
    footer.appendChild(ankiButton('anki-btn anki-btn--big', 'Leçon suivante ›', () => coursOpen(following.id)));
  }
  const actions = ankiEl('div', 'fiches-actions fiches-footer');
  if (lesson.readAt) {
    actions.appendChild(ankiButton('anki-btn anki-btn--ghost', '↩ Marquer non lue', () => {
      delete lesson.readAt;
      saveData();
      coursRender();
    }));
  }
  actions.appendChild(ankiButton('anki-btn anki-btn--ghost', '✏️ Modifier toute la leçon', () => coursGo('edit', { lessonId: lesson.id })));
  actions.appendChild(ankiButton('anki-btn anki-btn--ghost', '🗑 Supprimer', () => coursDelete([lesson], `la leçon « ${lesson.title} »`)));
  footer.appendChild(actions);
  wrap.appendChild(footer);
}

/* ── Écoute ────────────────────────────────────────────────── */

function coursSpeak(paper, button) {
  const visible = Array.from(paper.querySelectorAll('.fiches-paper__title, .cours-section h3, .cours-section h4, .cours-section p, .cours-section li, .cours-section tr')).filter((el) => el.getClientRects().length);
  // On reprend à la première ligne visible à l'écran.
  const first = Math.max(0, visible.findIndex((el) => el.getBoundingClientRect().bottom > 120));
  const queue = visible.slice(window.scrollY > 0 ? first : 0);
  if (!queue.length) return;
  const voice = { button, current: null };
  coursVoice = voice;
  button.textContent = '⏹ Arrêter';
  const step = (i) => {
    if (coursVoice !== voice) return;
    if (voice.current) voice.current.classList.remove('is-spoken');
    if (i >= queue.length) {
      coursStopVoice();
      return;
    }
    const el = queue[i];
    let text;
    if (el.tagName === 'TR') {
      text = Array.from(el.cells).map((cell) => cell.textContent).join(', ');
    } else {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('ul, ol, .cours-badge').forEach((child) => child.remove());
      text = clone.textContent;
    }
    text = text.replace(/\p{Extended_Pictographic}|️|→/gu, ' ').trim();
    if (!text) {
      step(i + 1);
      return;
    }
    voice.current = el;
    el.classList.add('is-spoken');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = 'fr-FR';
    speech.rate = 1.05;
    speech.onend = () => step(i + 1);
    speech.onerror = () => {
      if (coursVoice === voice) coursStopVoice();
    };
    voice.speech = speech; // garde la référence (sinon « onend » peut se perdre)
    window.speechSynthesis.speak(speech);
  };
  window.speechSynthesis.cancel();
  step(0);
}

function coursStopVoice() {
  if (!coursVoice) return;
  const voice = coursVoice;
  coursVoice = null;
  window.speechSynthesis.cancel();
  if (voice.current) voice.current.classList.remove('is-spoken');
  voice.button.textContent = '🔊 Écouter';
}

/* ── Modifier ──────────────────────────────────────────────── */

// Zone de texte avec boutons de mise en forme et aperçu en direct.
function coursTextEditor(parent, value, rows) {
  const tools = ankiEl('div', 'cours-editor__tools');
  const area = ankiEl('textarea', 'fiches-textarea');
  area.rows = rows;
  area.value = value;
  const preview = ankiEl('div', 'fiches-content cours-content cours-editor__preview');
  const draw = () => {
    preview.innerHTML = '';
    coursSections(area.value).forEach((section) => {
      const part = ankiEl('div');
      coursRenderText(part, section.text);
      preview.appendChild(part);
    });
  };
  const changed = () => {
    coursDirty = true;
    draw();
  };
  // Gras : entoure la sélection ; autres : préfixe chaque ligne sélectionnée.
  const bold = () => {
    const { selectionStart: from, selectionEnd: to } = area;
    const text = area.value.slice(from, to) || 'texte';
    area.setRangeText(`**${text}**`, from, to, 'end');
    area.focus();
    changed();
  };
  const prefix = (mark) => {
    const from = area.value.lastIndexOf('\n', area.selectionStart - 1) + 1;
    let to = area.value.indexOf('\n', area.selectionEnd);
    if (to === -1) to = area.value.length;
    const lines = area.value.slice(from, to).split('\n');
    const out = lines.map((line, i) => {
      const bare = line.replace(/^\s*(#{2,}\s+|[-*•]\s+|>\s?)/, '');
      if (mark.startsWith('> ') && i > 0) return `> ${bare}`;
      return `${mark}${bare}`;
    });
    area.setRangeText(out.join('\n'), from, to, 'end');
    area.focus();
    changed();
  };
  tools.appendChild(ankiButton('cours-tool', 'Gras', bold));
  [
    ['Titre', '## '],
    ['Sous-titre', '### '],
    ['• Liste', '- '],
    ...COURS_BOXES.map((box) => [`${box.icon} ${box.label}`, `> ${box.icon} `])
  ].forEach(([label, mark]) => tools.appendChild(ankiButton('cours-tool', label, () => prefix(mark))));
  area.addEventListener('input', changed);
  const split = ankiEl('div', 'cours-editor');
  split.append(area, preview);
  parent.append(tools, split);
  draw();
  return area;
}

function coursSectionForm(block, lesson, index, text) {
  const area = coursTextEditor(block, text, Math.min(24, Math.max(8, text.split('\n').length + 3)));
  const actions = ankiEl('div', 'anki-actions');
  actions.appendChild(ankiButton('anki-btn', 'Enregistrer', () => {
    const texts = coursSections(lesson.body).map((section) => section.text);
    const value = area.value.replace(/\s+$/, '');
    // Une partie vidée disparaît ; sinon on garde la ligne vide avant la suivante.
    if (value) texts[index] = index < texts.length - 1 ? `${value}\n` : value;
    else texts.splice(index, 1);
    const body = texts.join('\n').replace(/\s+$/, '');
    if (!body) {
      window.alert('Une leçon ne peut pas être vide.');
      return;
    }
    coursSaveBody(lesson, body);
    coursDirty = false;
    coursUi.editing = null;
    coursRender();
    const target = document.querySelectorAll('#cours-main .cours-section')[index];
    if (target) target.scrollIntoView({ block: 'start' });
  }));
  actions.appendChild(ankiButton('anki-btn anki-btn--ghost', 'Annuler', () => {
    if (!coursLeaveEdit()) return;
    coursUi.editing = null;
    coursRender();
  }));
  block.appendChild(actions);
}

function coursSaveBody(lesson, body) {
  if (body === lesson.body) return;
  lesson.body = body;
  lesson.edited = Date.now();
  saveData();
}

function coursRenderEdit(main) {
  const existing = coursById(coursUi.lessonId);
  const card = ankiEl('div', 'anki-card fiches-form');
  card.appendChild(ankiEl('h2', 'anki-title', existing ? 'Modifier la leçon' : 'Nouvelle leçon'));
  const field = (label, value) => {
    const row = ankiEl('label', 'anki-field');
    row.appendChild(ankiEl('span', 'anki-field__label', label));
    const input = ankiEl('input');
    input.type = 'text';
    input.value = value;
    input.addEventListener('input', () => {
      coursDirty = true;
    });
    row.appendChild(input);
    card.appendChild(row);
    return input;
  };
  const subject = field('Matière', existing ? existing.subject : coursUi.subject);
  const chapter = field('Chapitre', existing ? existing.chapter : '');
  const title = field('Titre de la leçon', existing ? existing.title : '');
  const deck = field('Paquet de cartes lié (facultatif)', existing ? existing.deck || '' : '');
  const tags = field('Tags des cartes à débloquer, séparés par des virgules', existing ? (existing.tags || []).join(', ') : '');
  card.appendChild(ankiEl('span', 'anki-field__label', 'Contenu'));
  const body = coursTextEditor(card, existing ? existing.body : '## Première partie\n', 22);
  const message = ankiEl('p', 'anki-form__message error');
  card.appendChild(message);
  const back = () => (existing ? coursGo('lesson', { lessonId: existing.id }) : coursGo(coursUi.subject ? 'subject' : 'home'));
  const actions = ankiEl('div', 'anki-actions');
  actions.appendChild(ankiButton('anki-btn', 'Enregistrer', () => {
    if (!subject.value.trim() || !chapter.value.trim() || !title.value.trim() || !body.value.trim()) {
      message.textContent = 'Matière, chapitre, titre et contenu sont obligatoires.';
      return;
    }
    let lesson = existing;
    if (!lesson) {
      const siblings = coursSubjectLessons(subject.value.trim());
      lesson = { id: uid(), created: Date.now(), order: siblings.length ? (siblings[siblings.length - 1].order || 0) + 1 : 1, body: '' };
      coursLessons().push(lesson);
    }
    Object.assign(lesson, {
      subject: subject.value.trim(),
      chapter: chapter.value.trim(),
      title: title.value.trim(),
      deck: deck.value.trim(),
      tags: tags.value.split(',').map((tag) => tag.trim()).filter(Boolean),
      body: body.value.replace(/\s+$/, ''),
      edited: Date.now()
    });
    saveData();
    coursDirty = false;
    coursGo('lesson', { subject: lesson.subject, lessonId: lesson.id });
  }));
  actions.appendChild(ankiButton('anki-btn anki-btn--ghost', 'Annuler', back));
  card.appendChild(actions);
  main.appendChild(card);
}

/* ── Importer ──────────────────────────────────────────────── */

// Leçon déjà présente : par sa référence, sinon matière + chapitre + titre.
function coursFindExisting(item) {
  return coursLessons().find((lesson) => (item.ref && lesson.ref === item.ref) || coursKey(lesson) === coursKey(item)) || null;
}

// Un réimport n'écrase jamais un texte modifié dans l'app, sauf demande.
function coursRunImport(items, overwrite) {
  let added = 0;
  let updated = 0;
  let kept = 0;
  items.forEach((item) => {
    const existing = coursFindExisting(item);
    if (!existing) {
      coursLessons().push({ id: uid(), ...item, created: Date.now() + added });
      added += 1;
    } else if (existing.edited && existing.body !== item.body && !overwrite) {
      Object.assign(existing, { deck: item.deck, tags: item.tags, order: item.order, ref: item.ref });
      kept += 1;
    } else {
      Object.assign(existing, item);
      delete existing.edited;
      updated += 1;
    }
  });
  saveData();
  coursGo('home', { subject: '', draft: null, flash: `Import terminé : ${added} leçon(s) ajoutée(s), ${updated} mise(s) à jour${kept ? `, ${kept} gardée(s) avec tes modifications` : ''}.` });
}

function coursRenderImport(main) {
  const card = ankiEl('div', 'anki-card fiches-import');
  card.appendChild(ankiEl('h2', 'anki-title', 'Importer des leçons'));
  card.appendChild(ankiEl('p', 'anki-muted', 'Choisis un ou plusieurs fichiers .txt (ou colle le texte). Une leçon déjà présente est mise à jour sans perdre son état « lue ».'));
  const help = ankiEl('details', 'fiches-help');
  help.appendChild(ankiEl('summary', '', 'Voir le format du fichier'));
  help.appendChild(ankiEl('p', 'anki-muted', 'Leçons séparées par une ligne « === ». « Paquet » et « Tags » désignent les cartes débloquées une fois la leçon lue. Encadrés : > 🧭 > 🔑 > ⚖️ > 🔀 > 💡 > ⚠️.'));
  help.appendChild(ankiEl('pre', 'fiches-example', COURS_FORMAT_EXAMPLE));
  card.appendChild(help);
  const fileLabel = ankiEl('label', 'anki-btn anki-file');
  fileLabel.appendChild(document.createTextNode('Choisir des fichiers .txt'));
  const input = ankiEl('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.txt,.md,text/plain,text/markdown';
  fileLabel.appendChild(input);
  card.appendChild(fileLabel);
  const paste = ankiEl('textarea', 'fiches-textarea');
  paste.rows = 6;
  paste.placeholder = 'Ou colle ici le contenu du fichier…';
  card.appendChild(paste);
  card.appendChild(ankiButton('anki-btn anki-btn--ghost', 'Analyser le texte collé', () => {
    coursUi.draft = { name: 'Texte collé', items: coursParse(paste.value) };
    drawPreview();
  }));
  const preview = ankiEl('div', 'fiches-import__preview');
  card.appendChild(preview);
  card.appendChild(ankiButton('anki-btn anki-btn--ghost', '← Retour', () => coursGo(coursUi.subject ? 'subject' : 'home')));
  main.appendChild(card);

  function drawPreview() {
    preview.innerHTML = '';
    const draft = coursUi.draft;
    if (!draft) return;
    if (!draft.items.length) {
      preview.appendChild(ankiEl('p', 'anki-form__message error', 'Aucune leçon trouvée : vérifie le format (Titre + contenu).'));
      return;
    }
    const fresh = draft.items.filter((item) => !coursFindExisting(item)).length;
    const conflicts = draft.items.filter((item) => {
      const existing = coursFindExisting(item);
      return existing && existing.edited && existing.body !== item.body;
    });
    preview.appendChild(ankiEl('p', 'anki-big', `${draft.name} : ${draft.items.length} leçon(s) trouvée(s), dont ${fresh} nouvelle(s)`));
    const list = ankiEl('ul', 'fiches-import__list');
    draft.items.forEach((item) => list.appendChild(ankiEl('li', '', `${item.subject} › ${item.title}`)));
    preview.appendChild(list);
    let overwrite = null;
    if (conflicts.length) {
      const label = ankiEl('label', 'cours-overwrite');
      overwrite = ankiEl('input');
      overwrite.type = 'checkbox';
      label.append(overwrite, ` Remplacer aussi les ${conflicts.length} leçon(s) que tu as modifiées (tes changements seront perdus)`);
      preview.appendChild(label);
    }
    preview.appendChild(ankiButton('anki-btn anki-btn--big', 'Importer', () => coursRunImport(draft.items, Boolean(overwrite && overwrite.checked))));
  }

  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const items = [];
    for (const file of files) items.push(...coursParse(await file.text()));
    coursUi.draft = { name: files.length === 1 ? files[0].name : `${files.length} fichiers`, items };
    drawPreview();
  });
  drawPreview();
}

/* ── Démarrage ─────────────────────────────────────────────── */

// Appelé par initFiches, qui crée le sélecteur Cours / Flashcards / Fiches.
function initCours() {
  coursLessons();
  coursRestoreUi();
  document.addEventListener('scroll', coursTrackScroll, { capture: true, passive: true });
  window.addEventListener('pagehide', coursStopVoice);
}
