// The address of a page as it may be written into a log. The page takes the wearer's name from `?name=`, so that nobody has
// to type it in a headset, and a log is no place for a name.

/**
 * The address without its `name` parameter, in any letter case and also when it is written with percent signs, and
 * without the part after `#`. A part in which a name follows a wrong sign (`?a=1?name=…`, `;name=…`, `&amp;name=…`) goes
 * as a whole: the page reads no name there, but somebody typed one. Everything else stays as it was written.
 * @param {string} address a whole address, or only its path and parameters
 */
export function withoutName(address) {
  const [page, ...query] = String(address).split('#')[0].split('?');
  if (!query.length) return page;
  const kept = query.join('?').split('&').filter((part) => [...new URLSearchParams(part).keys()][0]?.trim().toLowerCase() !== 'name' && !/(^|[?;]|%3f|%3b|%26)name(=|%3d)/i.test(part));
  return kept.join('&') ? `${page}?${kept.join('&')}` : page;
}
