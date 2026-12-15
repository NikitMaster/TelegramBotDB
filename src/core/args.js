'use strict';
/** Текст после команды. Работает и для "/set a b c", и для "/set@MyBot a b c". */
function payload(ctx) {
  const text = (ctx.message && ctx.message.text) || '';
  return text.replace(/^\/\S+\s*/, '').trim();
}
function words(ctx) {
  const p = payload(ctx);
  return p ? p.split(/\s+/) : [];
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
module.exports = { payload, words, escapeHtml };
