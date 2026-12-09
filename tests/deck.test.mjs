import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDecklist, countCards } from '../src/deck.js';
import { toCardData } from '../src/scryfall.js';
import { buildPrompt } from '../src/gemini.js';

test('parses a Moxfield export with sections, set codes and foils', () => {
  const txt = `Commander
1 Atraxa, Praetors' Voice (2X2) 190 *F*

Deck
1x Sol Ring (C21) 263
10 Forest
1 Fable of the Mirror-Breaker // Reflection of Kiki-Jiki
4 Forest

SIDEBOARD:
1 Swords to Plowshares`;
  const { entries, errors } = parseDecklist(txt);
  assert.equal(errors.length, 0);
  assert.equal(countCards(entries), 17);
  const atraxa = entries.find(e => e.name.startsWith('Atraxa'));
  assert.deepEqual([atraxa.set, atraxa.collector, atraxa.foil, atraxa.section], ['2x2', '190', true, 'commander']);
  assert.equal(entries.find(e => e.name === 'Forest').qty, 14);
  assert.ok(!entries.some(e => e.name === 'Swords to Plowshares'));
  assert.ok(parseDecklist(txt, { includeSideboard: true }).entries.some(e => e.name === 'Swords to Plowshares'));
});

test('double-faced cards keep two faces; adventures fold into one', () => {
  const dfc = toCardData({ id: 'a', oracle_id: 'o', name: 'A // B', layout: 'transform', color_identity: ['R'],
    card_faces: [{ name: 'A', mana_cost: '{R}', type_line: 'Creature', oracle_text: 'x', power: '1', toughness: '1' },
                 { name: 'B', mana_cost: '', type_line: 'Creature', oracle_text: 'y', power: '3', toughness: '3' }] });
  assert.equal(dfc.dfc, true); assert.equal(dfc.faces.length, 2); assert.equal(dfc.faces[1].power, '3');
  const adv = toCardData({ id: 'b', name: 'Bonecrusher Giant // Stomp', layout: 'adventure', colors: ['R'], power: '4', toughness: '3',
    card_faces: [{ name: 'Bonecrusher Giant', mana_cost: '{2}{R}', type_line: 'Creature — Giant', oracle_text: 'g', power: '4', toughness: '3' },
                 { name: 'Stomp', mana_cost: '{1}{R}', type_line: 'Instant — Adventure', oracle_text: 's' }] });
  assert.equal(adv.dfc, false); assert.equal(adv.faces.length, 1); assert.match(adv.faces[0].oracle_text, /Stomp/);
});

test('art prompt forbids text and references the style image', () => {
  const p = buildPrompt({ name: 'Sol Ring', type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.' }, {}, 'oil paint', 'glowing', true);
  assert.match(p, /no text/i); assert.match(p, /style reference/); assert.match(p, /glowing/);
});
