// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
const namedColors = 'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const named = new RegExp(`(?<![\\w-])(?:${namedColors.split(' ').join('|')})(?![\\w-])`, 'i');
const functional = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const hex = /#[0-9a-fA-F]{3,8}(?![\w-])/;

/** Whether a CSS value carries a literal color. Fragment references such as url(#id) are not colors. */
export function hasColorLiteral(value: string): boolean {
  const bare = value.replace(/url\([^)]*\)/gi, '');
  return hex.test(bare) || functional.test(bare) || named.test(bare);
}

/** String and template-literal text of TypeScript source with the line each starts on; comments and regex literals are skipped. */
export function stringLiterals(source: string): Array<{ line: number; text: string }> {
  const found: Array<{ line: number; text: string }> = [];
  let index = 0, line = 1, previous = '';
  const advance = () => { if (source[index] === '\n') line++; index++; };
  const quoted = (quote: string) => {
    const start = line; let text = ''; advance();
    while (index < source.length && source[index] !== quote) { if (source[index] === '\\') { text += source[index]; advance(); } text += source[index] ?? ''; advance(); }
    advance(); found.push({ line: start, text });
  };
  const template = () => {
    let start = line, text = ''; advance();
    while (index < source.length && source[index] !== '`') {
      if (source[index] === '\\') { text += source[index]; advance(); text += source[index] ?? ''; advance(); continue; }
      if (source[index] === '$' && source[index + 1] === '{') {
        found.push({ line: start, text }); text = ''; advance(); advance();
        code('}'); advance(); start = line; continue;
      }
      text += source[index]; advance();
    }
    advance(); found.push({ line: start, text });
  };
  const code = (until?: string) => {
    let depth = 0;
    while (index < source.length) {
      const char = source[index]!, next = source[index + 1];
      if (until && char === until && depth === 0) return;
      if (char === '{') depth++; else if (char === '}') depth--;
      if (char === '/' && next === '/') { while (index < source.length && source[index] !== '\n') advance(); continue; }
      if (char === '/' && next === '*') { advance(); advance(); while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) advance(); advance(); advance(); continue; }
      if (char === '/' && /^$|[(,=:[!&|?{};+\-*%<>~^]$/.test(previous)) {
        advance(); let inClass = false;
        while (index < source.length && (inClass || source[index] !== '/') && source[index] !== '\n') { if (source[index] === '\\') advance(); else if (source[index] === '[') inClass = true; else if (source[index] === ']') inClass = false; advance(); }
        advance(); previous = ')'; continue;
      }
      if (char === '"' || char === "'") { quoted(char); previous = ')'; continue; }
      if (char === '`') { template(); previous = ')'; continue; }
      if (!/\s/.test(char)) previous = /[\w$]/.test(char) ? 'a' : char;
      advance();
    }
  };
  code();
  return found;
}

/**
 * Color literals in styles or style code. Colors must come from the generated M3 tokens; a value
 * that is data rather than style is marked `color-literal-ok` on its line.
 */
export function colorLiterals(source: string, kind: 'css' | 'ts'): Array<{ line: number; text: string }> {
  const lines = source.split('\n'), allowed = (line: number) => lines[line - 1]?.includes('color-literal-ok') ?? false;
  if (kind === 'ts') {
    // A named color counts only where a string is a color or reads as CSS, so prose stays free.
    return stringLiterals(source).filter(({ line, text }) => !allowed(line) && (hex.test(text.replace(/url\([^)]*\)/gi, '')) || functional.test(text) || named.test(text) && (/^\s*[a-z]+\s*$/i.test(text) || /[:;]|\bsolid\b/.test(text))))
      .map(({ line }) => ({ line, text: lines[line - 1]!.trim() }));
  }
  const found: Array<{ line: number; text: string }> = [];
  const css = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
  for (const match of css.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/gi)) {
    if (!hasColorLiteral(match[2]!)) continue;
    const line = css.slice(0, match.index).split('\n').length + (match[0].slice(0, match[0].indexOf(match[2]!)).split('\n').length - 1);
    if (!allowed(line)) found.push({ line, text: lines[line - 1]!.trim() });
  }
  return found;
}
