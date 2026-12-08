/* ═══════════════════════════════════════════════════════════
   RÉVISIONS : RÉVISION EXPRESS (la dernière ligne droite)
   - Contenu dans express-pack.json : planning, puis par matière
     un programme, des questions, des tableaux à trous, des listes,
     les leçons prioritaires et les cartes ciblées.
   - Dans les données : appData.anki.expressMarks (su / à revoir, fait).
   ═══════════════════════════════════════════════════════════ */

const EXPRESS_UI_KEY = 'mydesk-express-ui';

let expressUi = { page: 'plan', onlyTodo: false, draw: null };
let expressPages = null;
const expressOpened = new Set();

function expressList(key) {
  if (!ankiIsObject(appData.anki)) appData.anki = {};
  if (!Array.isArray(appData.anki[key])) appData.anki[key] = [];
  return appData.anki[key];
}

function expressMark(id) {
  const mark = expressList('expressMarks').find((m) => m.id === id);
  return mark ? mark.v : '';
}

function expressSetMark(id, value) {
  const marks = expressList('expressMarks');
  const mark = marks.find((m) => m.id === id);
  if (mark) mark.v = value;
  else marks.push({ id, v: value });
  saveData();
  expressRender();
}

function expressRich(parent, tag, className, text) {
  const el = ankiEl(tag, className);
  fichesInline(el, String(text));
  parent.appendChild(el);
  return el;
}

// Cases à cocher : planning et programme d'une matière.
function expressSteps(card, pageId, steps) {
  steps.forEach((step) => {
    const id = `${pageId}:${step.id}`;
    const row = ankiEl('label', 'express-step');
    const box = ankiEl('input');
    box.type = 'checkbox';
    box.checked = expressMark(id) === 'ok';
    box.addEventListener('change', () => expressSetMark(id, box.checked ? 'ok' : ''));
    row.append(box, ankiEl('strong', 'express-step__time', step.time || ''));
    expressRich(row, 'span', '', step.label);
    card.appendChild(row);
  });
}

function expressQuestion(card, id, item) {
  const mark = expressMark(id);
  const box = ankiEl('details', `express-q${mark ? ` express-q--${mark}` : ''}`);
  box.open = expressOpened.has(id);
  box.addEventListener('toggle', () => (box.open ? expressOpened.add(id) : expressOpened.delete(id)));
  const summary = ankiEl('summary');
  if (item.tag) summary.appendChild(ankiEl('span', 'express-tag', item.tag));
  expressRich(summary, 'span', '', item.q);
  box.appendChild(summary);
  const list = ankiEl('ul');
  item.a.forEach((line) => expressRich(list, 'li', '', line));
  const actions = ankiEl('div', 'anki-actions');
  [['ok', '✅ Su'], ['ko', '🔁 À revoir']].forEach(([value, label]) => {
    actions.appendChild(
      ankiButton(`anki-btn${mark === value ? '' : ' anki-btn--ghost'}`, label, () => {
        expressOpened.delete(id);
        expressSetMark(id, value);
      })
    );
  });
  box.append(list, actions);
  card.appendChild(box);
}

const expressTools = {
  qa(card, page, tool) {
    const ids = tool.items.map((item) => `${page.id}:${item.id}`);
    const known = ids.filter((id) => expressMark(id) === 'ok').length;
    card.appendChild(ankiEl('p', 'anki-muted', `Réponds de mémoire (à voix haute ou au brouillon), puis ouvre. ${known} / ${ids.length} sues.`));
    const actions = ankiEl('div', 'anki-actions');
    actions.appendChild(
      ankiButton('anki-btn anki-btn--ghost', expressUi.onlyTodo ? 'Tout afficher' : 'Seulement ce qui n’est pas su', () => {
        expressUi.onlyTodo = !expressUi.onlyTodo;
        expressRender();
      })
    );
    if (tool.draw) {
      actions.appendChild(
        ankiButton('anki-btn', expressUi.draw ? 'Quitter le sujet blanc' : `🎲 Sujet blanc (${tool.draw} questions)`, () => {
          expressUi.draw = expressUi.draw
            ? null
            : ids.map((id) => [Math.random(), id]).sort().slice(0, tool.draw).map((pair) => pair[1]);
          expressOpened.clear();
          expressRender();
        })
      );
    }
    card.appendChild(actions);
    tool.items.forEach((item, i) => {
      const id = ids[i];
      if (expressUi.draw && tool.draw) {
        if (!expressUi.draw.includes(id)) return;
      } else if (expressUi.onlyTodo && expressMark(id) === 'ok') return;
      expressQuestion(card, id, item);
    });
  },

  // Tableau à trous : chaque case se découvre au clic.
  table(card, page, tool) {
    const cells = [];
    card.appendChild(
      ankiButton('anki-btn anki-btn--ghost', 'Tout montrer / tout cacher', () => {
        const hide = cells.every((cell) => !cell.classList.contains('express-hidden'));
        cells.forEach((cell) => cell.classList.toggle('express-hidden', hide));
      })
    );
    const wrap = ankiEl('div', 'express-scroll');
    const table = ankiEl('table', 'express-table');
    const head = table.insertRow();
    tool.head.forEach((text) => expressRich(head, 'th', '', text));
    tool.rows.forEach((row) => {
      const tr = table.insertRow();
      row.forEach((text, i) => {
        const cell = expressRich(tr, i ? 'td' : 'th', i ? 'express-hidden' : '', text);
        if (!i) return;
        cells.push(cell);
        cell.tabIndex = 0;
        const flip = () => cell.classList.toggle('express-hidden');
        cell.addEventListener('click', flip);
        cell.addEventListener('keydown', (event) => event.key === 'Enter' && flip());
      });
    });
    wrap.appendChild(table);
    card.appendChild(wrap);
  },

  list(card, page, tool) {
    const list = ankiEl('ul', 'express-list');
    tool.items.forEach((line) => expressRich(list, 'li', '', line));
    card.appendChild(list);
  },

  steps(card, page, tool) {
    expressSteps(card, page.id, tool.items);
  }
};

// Leçons prioritaires et cartes de la matière (données déjà dans l'app).
function expressLinks(main, page) {
  const card = ankiEl('div', 'anki-card');
  card.appendChild(ankiEl('h3', 'express-h', '📖 Leçons et cartes'));
  const wanted = (page.lessons || []).map((title) => ankiNormalize(title));
  const lessons = coursLessons()
    .filter((l) => ankiNormalize(l.subject) === ankiNormalize(page.subject || ''))
    .filter((l) => !wanted.length || wanted.includes(ankiNormalize(l.title)))
    .sort(coursSort);
  const links = ankiEl('div', 'anki-actions');
  lessons.forEach((lesson) => {
    links.appendChild(
      ankiButton('anki-btn anki-btn--ghost', `⚡ ${lesson.title}`, () => {
        coursPrefs.express = true;
        coursOpen(lesson.id);
      })
    );
  });
  card.appendChild(links);
  const sel = page.deck ? ankiPlanSel([{ deck: page.deck, tags: page.tags || [] }]) : {};
  if (Object.keys(sel).length) {
    card.appendChild(
      ankiButton('anki-btn anki-btn--big', '🧠 Lancer les flashcards de la matière', () => {
        fichesSetMode('cards');
        ankiSession = { sel, ahead: true };
        const first = ankiPickNext(ankiActiveQueue(), true);
        if (first) ankiShowCard(first);
        else ankiGo('session');
      })
    );
  }
  main.appendChild(card);
}

function expressRender() {
  const main = document.getElementById('express-main');
  if (!main) return;
  const scroll = window.scrollY;
  main.innerHTML = '';
  const pages = expressPages;
  if (!pages) {
    main.appendChild(ankiEl('p', 'anki-muted', 'Chargement de la révision express… (une connexion est nécessaire la première fois)'));
    return;
  }
  const page = pages.find((p) => p.id === expressUi.page) || pages[0];
  const nav = ankiEl('nav', 'anki-nav');
  pages.forEach((p) => {
    nav.appendChild(
      ankiButton(`anki-nav__btn${p === page ? ' active' : ''}`, p.title, () => {
        Object.assign(expressUi, { page: p.id, draw: null, onlyTodo: false });
        try {
          localStorage.setItem(EXPRESS_UI_KEY, p.id);
        } catch (error) {
          // stockage indisponible
        }
        expressRender();
      })
    );
  });
  main.appendChild(nav);
  if (page.note) expressRich(main, 'p', 'express-note', page.note);
  (page.tools || []).forEach((tool) => {
    if (!expressTools[tool.type]) return;
    const card = ankiEl('div', 'anki-card');
    card.appendChild(ankiEl('h3', 'express-h', tool.title));
    expressTools[tool.type](card, page, tool);
    main.appendChild(card);
  });
  if (page.subject) expressLinks(main, page);
  window.scrollTo(0, scroll);
}

function initExpress() {
  try {
    expressUi.page = localStorage.getItem(EXPRESS_UI_KEY) || 'plan';
  } catch (error) {
    // stockage indisponible
  }
  fetch('express-pack.json')
    .then((response) => response.json())
    .then((pack) => {
      expressPages = pack.pages;
      if (fichesMode === 'express') expressRender();
    })
    .catch(() => {});
}
