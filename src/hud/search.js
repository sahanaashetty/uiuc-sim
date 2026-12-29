// The search box on the map: buildings here as you type, or any other place by its name or address.

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const loose = (s) => plain(s).replace(/([a-z])\1+/g, '$1'); // "Foellinger" and "foelinger" are the same
const SMALL_WORDS = /^(and|of|the|for|at|in|on|&)$/i;

/** What people call a building for short: "Digital Computer Laboratory" is "dcl". */
export const initials = (name) => plain(name.replace(/\(.*?\)/g, '').split(/[\s-]+/).filter((w) => w && !SMALL_WORDS.test(w)).map((w) => w[0]).join(''));

/**
 * The names that match what was typed, best first: the start of the name or its initials, then the
 * start of any word, then anywhere in it. Equal matches stay in the order they came in.
 */
export function matchNames(names, query, n = 6) {
  const q = loose(query), letters = plain(query);
  if (!q) return [];
  const words = q.split(' ');
  const score = (name) => {
    const p = loose(name);
    if (p === q) return 0;
    if (letters.length > 2 && initials(name) === letters) return 1;
    if (p.startsWith(q)) return 2;
    if (` ${p}`.includes(` ${q}`)) return 3;
    if (words.every((w) => ` ${p}`.includes(` ${w}`))) return 4;
    if (letters.length > 1 && initials(name).startsWith(letters)) return 5;
    return q.length > 2 && p.includes(q) ? 6 : -1;
  };
  const hits = names.map((name) => ({ name, s: score(name) })).filter((m) => m.s >= 0);
  const clear = hits.some((m) => m.s < 6); // then the middle of a word ("photoGRAphic") is no match
  return hits
    .filter((m) => !clear || m.s < 6)
    .sort((a, b) => a.s - b.s)
    .slice(0, n)
    .map((m) => m.name);
}

export class SearchBox {
  /**
   * onActive(name) is told which suggestion is marked ('' for none), onType that the text changed.
   * onBuilding(name) goes to a building here. onElsewhere(text) looks a place up, loads it, and
   * resolves to whether that worked.
   */
  constructor({ form, input, list, onFocus, onType, onActive, onBuilding, onElsewhere }) {
    Object.assign(this, { form, input, list, onActive, onBuilding, onElsewhere });
    this.names = [];
    this.options = [];
    this.active = 0;
    input.addEventListener('input', () => {
      onType();
      this.show();
    });
    input.addEventListener('focus', () => {
      onFocus();
      this.show();
    });
    input.addEventListener('blur', () => this.hide());
    input.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step && this.options.length) {
        e.preventDefault();
        this.setActive(this.active < 0 && step < 0 ? this.options.length - 1 : (this.active + step + this.options.length) % this.options.length);
      }
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.pick(this.options[this.active]);
    });
    // Before the input's blur hides the list.
    list.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const li = e.target.closest('li');
      if (li) this.pick(this.options[Number(li.dataset.i)]);
    });
  }

  /** names: every building here, the best known first. */
  setNames(names) {
    this.names = names;
  }

  show() {
    const text = this.input.value.trim();
    this.options = (text ? matchNames(this.names, text) : this.names.slice(0, 6)).map((name) => ({ name }));
    if (text.length > 2) this.options.push({ elsewhere: text });
    this.list.replaceChildren(
      ...this.options.map((o, i) => {
        const li = document.createElement('li');
        li.id = `search-${i}`;
        li.role = 'option';
        li.dataset.i = i;
        li.textContent = o.name || `Look elsewhere for “${o.elsewhere}”`;
        li.classList.toggle('elsewhere', !o.name);
        return li;
      }),
    );
    this.list.hidden = !this.options.length;
    this.input.setAttribute('aria-expanded', String(!!this.options.length));
    this.setActive(text ? 0 : -1); // before anything is typed, Enter alone goes nowhere
  }

  hide() {
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.onActive('');
  }

  /** Clears the box and steps out of it. Returns whether there was anything to do. */
  leave() {
    const had = !!this.input.value || document.activeElement === this.input;
    this.input.value = '';
    this.input.blur();
    return had;
  }

  setActive(i) {
    this.active = i;
    [...this.list.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    if (this.options[i]) this.input.setAttribute('aria-activedescendant', `search-${i}`);
    else this.input.removeAttribute('aria-activedescendant');
    this.onActive(this.options[i]?.name || '');
  }

  async pick(option) {
    if (!option) return;
    this.hide();
    const ok = option.name ? this.onBuilding(option.name) : await this.onElsewhere(option.elsewhere);
    if (ok !== false) this.input.value = '';
  }
}
