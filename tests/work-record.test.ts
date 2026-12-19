// tests/work-record.test.ts — the text a registry sends, as the entry stores it.
//
// A registry's title is compared by Pass 1 with the title `pensmith add`
// stored, so a title is made from a record in one place for both: the
// subtitle a registry keeps apart is joined to it, and a character reference
// is decoded, except where decoding would change what Pass 1 reads.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registryText, titleWithSubtitle, wholeTitle } from '../bin/lib/sources/work-record.js';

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
