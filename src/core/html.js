// Converts plain text with light Markdown into balanced, escaped HTML.
//
// Notesnook sanitizes HTML on the device, but it checks balance first: one
// unclosed or mismatched tag turns the whole note into a code block. So we
// never pass raw HTML through. Every tag below is opened and closed here, and
// all text is escaped before it is placed between tags.

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i;
const PLACEHOLDER = /\u0000(\d+)\u0000/g;

export const escapeHtml = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeAttr = (value) => escapeHtml(value).replace(/"/g, "&quot;");

export const escapeAttribute = (value) =>
  escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * Escapes text and turns [text](url), bare http(s) links and **bold** into
 * HTML. Everything else, including any raw HTML in the input, stays text.
 */
export function inlineHtml(value) {
  const slots = [];
  const hold = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let text = String(value).replace(/\u0000/g, "");

  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (all, label, url) => {
    let clean = url;
    let tail = "";
    while (/[.,;:!?]$/.test(clean)) {
      tail = clean.slice(-1) + tail;
      clean = clean.slice(0, -1);
    }
    if (!SAFE_URL.test(clean)) return all;
    const anchor = `<a href="${escapeAttr(clean)}">${escapeHtml(label.replace(/\*+/g, ""))}</a>`;
    return hold(anchor) + tail;
  });

  text = text.replace(/https?:\/\/[^\s<>"']+/g, (url) => {
    let clean = url;
    let tail = "";
    while (/[.,;:!?)\]'"]$/.test(clean)) {
      tail = clean.slice(-1) + tail;
      clean = clean.slice(0, -1);
    }
    if (!SAFE_URL.test(clean)) return url;
    return hold(`<a href="${escapeAttr(clean)}">${escapeHtml(clean)}</a>`) + tail;
  });

  text = escapeHtml(text).replace(/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/g, "<strong>$1</strong>");
  return text.replace(PLACEHOLDER, (_, index) => slots[Number(index)]);
}

/**
 * Converts a note body to HTML. Supported structure: ## headings (levels 1-3,
 * rendered as h2/h3), - or * bullets, 1. numbered steps, > quotes, and blank
 * lines between paragraphs.
 */
export function toHtml(body) {
  const out = [];
  let list = null;
  const close = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };

  const text = String(body).replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) {
      close();
      continue;
    }
    let match;
    if ((match = /^(#{1,3})\s+(.+)$/.exec(line))) {
      close();
      const level = match[1].length === 3 ? 3 : 2;
      out.push(`<h${level}>${inlineHtml(match[2])}</h${level}>`);
    } else if ((match = /^[-*\u2022]\s+(.+)$/.exec(line))) {
      if (list !== "ul") {
        close();
        out.push("<ul>");
        list = "ul";
      }
      out.push(`<li>${inlineHtml(match[1])}</li>`);
    } else if ((match = /^\d+[.)]\s+(.+)$/.exec(line))) {
      if (list !== "ol") {
        close();
        out.push("<ol>");
        list = "ol";
      }
      out.push(`<li>${inlineHtml(match[1])}</li>`);
    } else if ((match = /^>\s+(.+)$/.exec(line))) {
      close();
      out.push(`<blockquote><p>${inlineHtml(match[1])}</p></blockquote>`);
    } else {
      close();
      out.push(`<p>${inlineHtml(line)}</p>`);
    }
  }
  close();
  return out.length ? out.join("") : "<p></p>";
}
