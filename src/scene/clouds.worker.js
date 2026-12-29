// Builds the cumulus panorama (clouds.js) off the main thread, so switching to Painterly never freezes.

import { cloudPixels } from './clouds.js';

self.onmessage = ({ data: [w, h] }) => {
  const px = cloudPixels(w, h);
  self.postMessage(px, [px.buffer]);
};
