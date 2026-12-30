// Case-insensitive regex compilation with support for inline (?i:...) and (?-i:...) groups.
//
// Older Node.js versions can't parse those groups. For them the pattern is rewritten so that it
// is compiled without the "i" flag, by listing both cases of each case-insensitive letter.

const INLINE_MODIFIER = /\(\?-?i:/;

const swapCase = (char) => {
  if (/[a-z]/.test(char)) {
    return char.toUpperCase();
  }

  return /[A-Z]/.test(char) ? char.toLowerCase() : null;
};

// Return the escape sequence starting from the given position
const readEscape = (pattern, pos) =>
  /^\\(?:x[0-9a-f]{2}|u[0-9a-f]{4}|c[a-z]|k<[^>]*>|[^])/i.exec(pattern.slice(pos))?.[0] ?? '\\';

// Return the character that a class member stands for (null for sets such as \d)
const memberToChar = (member) => {
  if (member.length === 1) {
    return member;
  }

  if (/^\\[xu]/.test(member) && member.length > 2) {
    return String.fromCharCode(parseInt(member.slice(2), 16));
  }

  return /^\\[^a-z0-9]$/i.test(member) ? member[1] : null;
};

// Read a character class, adding the missing letter cases if needed
const readClass = (pattern, start, ignoreCase) => {
  let pos = start + 1;
  const prefix = pattern[pos] === '^' ? '[^' : '[';
  if (prefix === '[^') {
    pos++;
  }

  const members = [];
  while (pos < pattern.length && pattern[pos] !== ']') {
    const member = pattern[pos] === '\\' ? readEscape(pattern, pos) : pattern[pos];
    members.push(member);
    pos += member.length;
  }

  const source = pattern.slice(start, pos + 1);
  if (!ignoreCase) {
    return { source, converted: source };
  }

  const extra = new Set();
  for (let i = 0; i < members.length; i++) {
    const first = memberToChar(members[i]);
    if (first === null) {
      continue;
    }

    let last = first;
    if (members[i + 1] === '-' && i + 2 < members.length) {
      last = memberToChar(members[i + 2]) ?? first;
      i += 2;
    }

    for (let code = first.charCodeAt(0); code <= last.charCodeAt(0); code++) {
      const swapped = swapCase(String.fromCharCode(code));
      if (swapped) {
        extra.add(swapped);
      }
    }
  }

  // A leading hyphen would form a range with the added letters
  const body = members.join('').replace(/^-/, '\\-');
  return { source, converted: `${prefix}${[...extra].join('')}${body}]` };
};

export const expandCase = (pattern) => {
  const groups = [];
  let ignoreCase = true;
  let result = '';
  let pos = 0;

  while (pos < pattern.length) {
    const char = pattern[pos];

    if (char === '\\') {
      const escape = readEscape(pattern, pos);
      const letter = /^\\[xu]./.test(escape) ? memberToChar(escape) : null;
      const swapped = ignoreCase && letter ? swapCase(letter) : null;
      result += swapped ? `[${letter}${swapped}]` : escape;
      pos += escape.length;
    } else if (char === '[') {
      const { source, converted } = readClass(pattern, pos, ignoreCase);
      result += converted;
      pos += source.length;
    } else if (char === '(') {
      const [prefix] = /^\((?:\?(?:-?i:|[:=!]|<[=!]|<[^>]*>))?/.exec(pattern.slice(pos));
      groups.push(ignoreCase);
      if (INLINE_MODIFIER.test(prefix)) {
        ignoreCase = prefix === '(?i:';
        result += '(?:';
      } else {
        result += prefix;
      }
      pos += prefix.length;
    } else {
      if (char === ')') {
        ignoreCase = groups.pop() ?? ignoreCase;
      }

      const swapped = ignoreCase ? swapCase(char) : null;
      result += swapped ? `[${char}${swapped}]` : char;
      pos++;
    }
  }

  return result;
};

export const compileRegex = (pattern) => {
  if (!INLINE_MODIFIER.test(pattern)) {
    return new RegExp(pattern, 'i');
  }

  try {
    return new RegExp(pattern, 'i');
  } catch {
    // Also throws if the pattern has other errors
    return new RegExp(expandCase(pattern));
  }
};
