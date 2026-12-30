// Parser for ADLSearch.xml
import { XMLParser, XMLValidator } from 'fast-xml-parser';

import { compileRegex } from './regex.js';

const SIZE_UNITS = {
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  alwaysCreateTextNode: true,
  parseTagValue: false,
  parseAttributeValue: false,
  // Whitespace can be a meaningful part of a pattern
  trimValues: false,
  isArray: (name) => name === 'SearchGroup' || name === 'Search',
});

const getText = (search, name) => search[name]?.['#text'] ?? '';

// Negative values mean that there is no limit
const parseSize = (search, name) => {
  const text = getText(search, name).trim() || '-1';
  const value = Number(text);
  if (!Number.isInteger(value)) {
    throw new Error(`invalid ${name} "${text}"`);
  }

  if (value < 0) {
    return -1;
  }

  return value * (SIZE_UNITS[getText(search, 'SizeType').trim().toLowerCase()] ?? 1);
};

// The pattern is always case-insensitive, so the Boost modifiers for that can be removed
const normalizePattern = (pattern) =>
  pattern.replaceAll('(?-i)', '').replaceAll('(?i)', '').replace(/^\(\?i:/, '(?:');

const parseRule = (search) => ({
  category: getText(search, 'DestDirectory').trim(),
  sourceType: getText(search, 'SourceType').trim(),
  regex: compileRegex(normalizePattern(getText(search, 'SearchString'))),
  minSize: parseSize(search, 'MinSize'),
  maxSize: parseSize(search, 'MaxSize'),
});

const isActiveRegexRule = (search) =>
  search.SearchString?.['@RegEx'] === '1' && getText(search, 'IsActive').trim() === '1';

// Returns the active regex rules
export const parseRules = (content) => {
  const xml = content.replace(/^\uFEFF/, '');
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new Error(`Invalid XML on line ${validation.err.line}: ${validation.err.msg}`);
  }

  const root = parser.parse(xml).ADLSearch;
  if (!root) {
    throw new Error('Not an ADLSearch.xml file');
  }

  const rules = (root.SearchGroup ?? [])
    .flatMap((group) => group.Search ?? [])
    .filter(isActiveRegexRule)
    .map((search) => {
      try {
        return parseRule(search);
      } catch (e) {
        throw new Error(`Invalid rule in category "${getText(search, 'DestDirectory').trim()}": ${e.message}`);
      }
    });

  if (!rules.length) {
    throw new Error('No active regex rules were found');
  }

  return rules;
};
