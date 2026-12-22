// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HTML_POLICY, LocalVisualPreview, VisualContent, htmlSrcDoc, visualFormat, visualFormatName } from '../src/design-canvas/visual-preview.js';

test('visual formats are known by media type first and by file name for uploads without one', () => {
  assert.equal(visualFormat({ mediaType: 'image/svg+xml', name: 'a' }), 'svg');
  assert.equal(visualFormat({ mediaType: 'text/html; charset=utf-8', name: 'a' }), 'html');
  assert.equal(visualFormat({ mediaType: 'text/vnd.mermaid', name: 'a' }), 'mermaid');
  assert.equal(visualFormat({ mediaType: 'application/octet-stream', name: '流程.MMD' }), 'mermaid');
  assert.equal(visualFormat({ mediaType: 'application/octet-stream', name: 'page.htm' }), 'html');
  assert.equal(visualFormat({ mediaType: 'image/png', name: 'plan.png' }), undefined);
  assert.equal(visualFormat({ mediaType: 'text/plain', name: 'notes.txt' }), undefined);
});

test('HTML artifacts are framed behind a policy that blocks every load', () => {
  const doc = htmlSrcDoc('<img src="https://example.com/a.png"><script>parent.x=1</script>');
  assert.ok(doc.startsWith('<!doctype html>' + HTML_POLICY));
  assert.match(HTML_POLICY, /default-src 'none'/);
  assert.doesNotMatch(HTML_POLICY, /script-src|connect-src|https?:/);
  assert.doesNotMatch(htmlSrcDoc('<META HTTP-EQUIV="Refresh" content="0;url=https://example.com">x'), /refresh/i);
  assert.match(doc, /a,area\{pointer-events:none\}/);
});

test('cloud and local visual previews share one render: HTML is a script-less sandboxed frame from the first paint', () => {
  const html = renderToStaticMarkup(h(VisualContent, { format: 'html', text: '<h1>本机页面</h1><script>document.write("X")</script>', alt: 'page.html' }));
  assert.match(html, /<iframe class="visual-preview is-html" sandbox=""/);
  assert.match(html, /referrerpolicy="no-referrer"/i);
  assert.match(html, /本机页面/);
  assert.doesNotMatch(html, /allow-scripts/);
  // A local draft is read from this browser; over the limit it is never read at all.
  let reads = 0;
  const read = async () => { reads++; return new Blob(['<svg/>']); };
  const record = { draftId: 'd', revision: 1, mediaType: 'application/octet-stream', name: 'plan.svg', size: 2 * 1024 * 1024 };
  assert.match(renderToStaticMarkup(h(LocalVisualPreview, { record, read, alt: 'plan.svg' })), /class="visual-preview is-message"/);
  assert.match(renderToStaticMarkup(h(LocalVisualPreview, { record: { ...record, size: 10 }, read, alt: 'plan.svg' })), /class="visual-preview is-loading"/);
  assert.equal(renderToStaticMarkup(h(LocalVisualPreview, { record: { ...record, name: 'plan.png', mediaType: 'image/png' }, read, alt: 'plan.png' })), '');
  assert.equal(reads, 0);
  assert.equal(visualFormatName('html'), 'HTML');
  assert.equal(visualFormatName('mermaid'), 'Mermaid 流程图');
});
