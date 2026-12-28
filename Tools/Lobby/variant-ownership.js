'use strict';
// Which style a profile variant channel accepts. Shared by the lobby on the VPS (profiles, port catalog) and the
// variant reader of the build (cosmetic-variants.js); it has no dependency so the VPS ships it alone.

/** A rich colour as the 13.40 client writes it: RichColor.<four float bit patterns, %08X each>. */
const RICH_COLOR_VALUE = /^RichColor\.[0-9A-F]{32}$/i;

/** Whether a profile variant channel accepts `active`: one of its owned styles, or for a rich colour channel any
 *  colour (a bare "RichColor" reads as no tag in the client, which then refuses to save the outfit). */
const ownsVariant = (variant, active) => typeof active === 'string'
  && (variant.owned.includes('RichColor') ? RICH_COLOR_VALUE.test(active) : variant.owned.includes(active));

module.exports = { RICH_COLOR_VALUE, ownsVariant };
