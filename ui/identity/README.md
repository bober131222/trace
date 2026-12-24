# TRACE visual identity

The TRACE mark and the three original, AI-generated Studio mascots are provided with this repository under its MIT license. `studio-team.webp` is a strip of three portraits. The full composition in `workshop.webp` (1536 × 1024) is both the background and the texture atlas for a fixed-camera scene. Three.js renders the characters’ heads, eyes and tools. Keep the camera and framing in sync with the joints and eye sockets in `workshop-scene.js`, the pointer targets in `workshop-motion.js` and the buttons in `workshop.css`. The table labels, captions and controls use HTML. Reduced motion and devices without WebGL use the same picture and controls, without the 3D layer.

The three `crew-*.webp` images are separate portraits for the role selector. `cable.webp` illustrates the agent connection step. These original AI-generated scenes are also provided under the MIT license. Their edges fade into the page in CSS.

The product marks in `providers/` are unchanged assets from [Lobe Icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg` 1.107.0, [MIT](providers/LICENSE)). They identify the corresponding integrations. Product names and trademarks belong to their respective owners. The app does not fetch any of these assets from a third party at runtime.
