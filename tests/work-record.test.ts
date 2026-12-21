// tests/work-record.test.ts — the text a registry sends, as the entry stores it.
//
// A registry's title is compared by Pass 1 with the title `pensmith add`
// stored, so a title is made from a record in one place for both: the
// subtitle a registry keeps apart is joined to it, and a character reference
// is decoded, except where decoding would change what Pass 1 reads.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registryText, titleWithSubtitle, wholeTitle } from '../bin/lib/sources/work-record.js';
import { matchTitle } from '../bin/lib/verify/work-match.js';

test('titleWithSubtitle: the title and its subtitle, joined as one whole title', () => {
  assert.equal(titleWithSubtitle('XGBoost', 'A Scalable Tree Boosting System'), 'XGBoost: A Scalable Tree Boosting System');
  assert.equal(titleWithSubtitle('XGBoost', undefined), 'XGBoost');
  assert.equal(titleWithSubtitle('XGBoost', '  '), 'XGBoost');
  assert.equal(titleWithSubtitle('XGBoost', null), 'XGBoost');
});

test('titleWithSubtitle: a subtitle the title already ends with is not said twice', () => {
  assert.equal(
    titleWithSubtitle('XGBoost: A Scalable Tree Boosting System', 'A Scalable Tree Boosting System'),
    'XGBoost: A Scalable Tree Boosting System',
  );
  // Case and punctuation do not make the subtitle a different one.
  assert.equal(titleWithSubtitle('Planck 2018 results. VI. Cosmological parameters', 'VI: cosmological parameters'), 'Planck 2018 results. VI. Cosmological parameters');
  // A subtitle that only shares words with the title is a subtitle.
  assert.equal(titleWithSubtitle('Deep learning', 'A deep learning primer'), 'Deep learning: A deep learning primer');
});

test('wholeTitle is the same title, so Pass 1 and the stored entry cannot differ', () => {
  assert.equal(wholeTitle({ title: 'XGBoost', subtitle: 'A Scalable Tree Boosting System' }), titleWithSubtitle('XGBoost', 'A Scalable Tree Boosting System'));
  assert.equal(wholeTitle({ title: 'XGBoost' }), 'XGBoost');
});

test('registryText: character references decoded once, whitespace made one space', () => {
  assert.equal(registryText('Social Science &amp; Medicine'), 'Social Science & Medicine');
  assert.equal(registryText('Endogenous R&amp;D Spillovers'), 'Endogenous R&D Spillovers');
  assert.equal(registryText('Caf&eacute; &#8212; &#x2014; &quot;x&quot;'), 'Café — — "x"');
  // A decoded ampersand is not decoded again.
  assert.equal(registryText('AT&amp;amp;T'), 'AT&amp;T');
  assert.equal(registryText('<i>Planck</i>\n                    2018 results'), '<i>Planck</i> 2018 results');
  assert.equal(registryText('  padded  '), 'padded');
  // A reference that names no character is left as sent.
  assert.equal(registryText('a &bogus; b'), 'a &bogus; b');
});

test('registryText: a "<" that opens a tag stays a reference, a "<" that compares is decoded', () => {
  assert.equal(registryText('&lt;i&gt;E. coli&lt;/i&gt; growth'), '&lt;i&gt;E. coli&lt;/i&gt; growth');
  assert.equal(registryText('&#60;sub&#62;2&#60;/sub&#62;'), '&#60;sub&#62;2&#60;/sub&#62;');
  assert.equal(registryText('&lt;math&gt;&lt;mi&gt;x&lt;/mi&gt;&lt;/math&gt;'), '&lt;math&gt;&lt;mi&gt;x&lt;/mi&gt;&lt;/math&gt;');
  assert.equal(registryText('Effects at P &lt; 0.05'), 'Effects at P < 0.05');
  assert.equal(registryText('x&lt;0.5 and y &gt; 2'), 'x<0.5 and y > 2');
});

// An XML serialiser indents what it prints, and Crossref hands IEEE, IOP and
// IOP-hosted titles that way. The break before a subscript is indentation, and
// the subscript belongs to the glyph before it; the break after one is the
// space the publisher typed or the join the next formula glyph needs.
test('registryText: the break an XML serialiser puts beside a sub or sup tag is indentation, so a formula reads as one', () => {
  const ieee = 'Diagnostics in C\n                    <sub>4</sub>\n                    F\n                    <sub>7</sub>\n                    N-Mixture, CO2 and Technical Air';
  assert.equal(registryText(ieee), 'Diagnostics in C<sub>4</sub>F<sub>7</sub>N-Mixture, CO2 and Technical Air');
  assert.equal(registryText('Fe\n  <sup>3+</sup>\n  O\n  <sub>4</sub>\n  nanoparticles'), 'Fe<sup>3+</sup>O<sub>4</sub> nanoparticles');
  assert.equal(registryText('X\n  <inf>2</inf>\n  Y'), 'X<inf>2</inf>Y');
  assert.equal(registryText('CO\n <jats:sub>2</jats:sub>\n Y'), 'CO<jats:sub>2</jats:sub>Y', 'under a namespace prefix');
});

test('registryText: a break after a subscript before a word is a word break, and before the rest of a formula is none', () => {
  // IOP: "CO\n <sub>2</sub>\n laser polishing" is the words "CO2 laser polishing", not "CO2laser".
  assert.equal(registryText('CO\n    <sub>2</sub>\n    laser polishing of microfluidic channels'), 'CO<sub>2</sub> laser polishing of microfluidic channels');
  assert.equal(registryText('a CO\n    <sub>2</sub>\n    pulsed tuneable laser'), 'a CO<sub>2</sub> pulsed tuneable laser');
  // Title Case, as IEEE sets its titles: a word of more than an element's letters is a word.
  assert.equal(registryText('SF\n <sub>6</sub>\n Gas Insulated Switchgear'), 'SF<sub>6</sub> Gas Insulated Switchgear');
  assert.equal(registryText('Capture of CO\n <sub>2</sub>\n Emissions'), 'Capture of CO<sub>2</sub> Emissions');
  assert.equal(registryText('TiO\n <sub>2</sub>\n Nanoparticles'), 'TiO<sub>2</sub> Nanoparticles');
  assert.equal(registryText('CO\n <sub>2</sub>\n 2020 Report'), 'CO<sub>2</sub> 2020 Report', 'a number is not part of the formula');
  // What continues a formula: an element's letters, a bracket, a hyphen, punctuation.
  assert.equal(registryText('Ca\n <sub>10</sub>\n (PO\n <sub>4</sub>\n )\n <sub>6</sub>\n OH'), 'Ca<sub>10</sub>(PO<sub>4</sub>)<sub>6</sub>OH');
  assert.equal(registryText('CO\n <sub>2</sub>\n -based sorbents'), 'CO<sub>2</sub>-based sorbents');
  assert.equal(registryText('H\n <sub>2</sub>\n , N\n <sub>2</sub>\n and Ar'), 'H<sub>2</sub>, N<sub>2</sub> and Ar');
  // A space typed on one line is the publisher's.
  assert.equal(registryText('CO <sub>2</sub> laser'), 'CO <sub>2</sub> laser');
  assert.equal(registryText('reduction of CO 2'), 'reduction of CO 2');
});

test('registryText: a short English word that is no element\'s symbol is a word after a subscript, whatever its case', () => {
  assert.equal(registryText('CO\n <sub>2</sub>\n To Methanol'), 'CO<sub>2</sub> To Methanol');
  assert.equal(registryText('Conversion Of CO\n <sub>2</sub>\n On Copper'), 'Conversion Of CO<sub>2</sub> On Copper');
  assert.equal(registryText('SF\n <sub>6</sub>\n By Plasma'), 'SF<sub>6</sub> By Plasma');
  assert.equal(registryText('Vitamin D\n <sub>3</sub>\n A Review'), 'Vitamin D<sub>3</sub> A Review');
  // Symbols of elements that are also words (In, As, At) are still a formula's: "Zn3In2S6".
  assert.equal(registryText('Zn\n <sub>3</sub>\n In\n <sub>2</sub>\n S\n <sub>6</sub>\n Photocatalyst'), 'Zn<sub>3</sub>In<sub>2</sub>S<sub>6</sub> Photocatalyst');
  assert.equal(registryText('Ga\n <sub>2</sub>\n O\n <sub>3</sub>\n Films'), 'Ga<sub>2</sub>O<sub>3</sub> Films');
});

test('registryText: only a script tag takes the break; any other tag or text keeps its whitespace as one space', () => {
  assert.equal(registryText('word\n <i>italic</i>\n word'), 'word <i>italic</i> word');
  assert.equal(registryText('a\nb'), 'a b');
  assert.equal(registryText('x\n  <subtitle>y</subtitle>\n  z'), 'x <subtitle>y</subtitle> z', 'a tag that only begins with "sub" is not one');
  // Markup typed as character references is left as sent, so no break beside it is read as indentation.
  assert.equal(registryText('C\n&lt;sub&gt;4&lt;/sub&gt;\nF'), 'C &lt;sub&gt;4&lt;/sub&gt; F');
});

// A numeric reference is inert text until it is decoded, and a decoded one can
// be a terminal's escape sequence or a character that reorders what is shown.
// A stored title is printed by `add` and written to the library and the bib.
test('registryText: a control or bidi-override character, typed or as a reference, is dropped', () => {
  assert.equal(registryText('&#27;[31mX &#8238;Y &#7;'), '[31mX Y');
  assert.equal(registryText('a\u001b[2Jb\u0007c\u0085d\u007fe\u009bf'), 'a[2Jbcdef');
  for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
    assert.equal(registryText(`a${String.fromCodePoint(cp)}b`), 'ab', cp.toString(16));
    assert.equal(registryText(`a&#x${cp.toString(16)};b`), 'ab', cp.toString(16));
  }
  // Spacing controls are spacing; the joiners and direction marks that real text holds stay.
  assert.equal(registryText('a\tb\nc\rd'), 'a b c d');
  assert.equal(registryText('a\u200db\u200cc\u200ed\u200f'), 'a\u200db\u200cc\u200ed\u200f');
});

test('titleWithSubtitle: a subtitle is skipped only when the title already ends with its words', () => {
  // The same letters at the end of a longer word are not the same words.
  assert.equal(titleWithSubtitle('Cyberbullying', 'Bullying'), 'Cyberbullying: Bullying');
  assert.equal(titleWithSubtitle('Smalltalk in Practice', 'Practice'), 'Smalltalk in Practice');
  assert.equal(titleWithSubtitle('Smalltalk', 'Talk'), 'Smalltalk: Talk');
  // Several words, all of them.
  assert.equal(titleWithSubtitle('The Art of Programming', 'of Programming'), 'The Art of Programming');
  assert.equal(titleWithSubtitle('The Art of Programming', 'Art of Programmings'), 'The Art of Programming: Art of Programmings');
  // A subtitle with no word in it (punctuation, a symbol) is not a subtitle.
  assert.equal(titleWithSubtitle('Why', '?'), 'Why');
  assert.equal(titleWithSubtitle('Why', '...'), 'Why');
});

test('titleWithSubtitle: an entry with another subtitle is not matched with a title the join shortened', () => {
  // The record's whole title is "Cyberbullying: Bullying". Cut to "Cyberbullying",
  // it paired with the main title of an entry whose subtitle is a different one.
  const record = { title: 'Cyberbullying', subtitle: 'Bullying' };
  assert.equal(matchTitle('Cyberbullying: Prevention', record).ok, false);
  assert.equal(matchTitle('Cyberbullying: Bullying', record).ok, true);
});
