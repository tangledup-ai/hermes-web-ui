# Quant Bot artwork

The picker uses the ten Q finishes listed in packages/shared/person-bots.ts.
Q01 is the default for new Bots and retired appearances. Stored titles and
session IDs stay unchanged.

Each directory contains a 480 × 480 transparent idle.png and six animated
WebPs. Render at 1440 × 1440, average the nine samples per pixel with
premultiplied alpha, then encode directly to WebP with lossless alpha.
An intermediate GIF would discard partial edge coverage. Extract idle.png
from the first decoded idle frame so selection does not change its colors.

| Action | Duration at 25 fps |
| --- | --- |
| idle | 2.8 s |
| thinking | 2.4 s |
| searching | 2.4 s |
| done | 2.0 s |
| error | 3.0 s |
| sleeping | 3.2 s |

The still bounds are (64, 37)–(416, 439) and the thinking union spans
(34, 32)–(417, 443), with exclusive right and bottom coordinates.
Only the selected picker option animates. Reduced motion keeps the still.
