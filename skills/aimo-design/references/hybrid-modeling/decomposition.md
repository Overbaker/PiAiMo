# Decomposition (`shape.decompose`)

**Input:** one neutral mesh asset. **Output:** named parts, each an immutable asset with lineage (source asset, source hash, segmenter identity) and candidate boundaries/connections. **Depends on:** a reference mesh (generated or imported).

- Name parts by architectural role (roof, facade bay, stair, canopy, column), not by face index. Face indices change after remeshing and are never stable references.
- Connectivity splitting is the credential-free default; an external segmenter is optional. If segmentation fails or would drop geometry, keep the original asset as one part and say so.
- Declare topology intent per part: open shell (roofs, canopies, walls), closed solid (massing), and between parts: intended union, intentional interpenetration (crossing ribbons), or separate. Do not seal an open shell or fuse intentional crossings to make a metric work.
- Shared boundaries between adjacent parts must be fixed (seam anchors, tangency expectations, allowed gap) before parts are fitted in parallel.

Example: a pavilion mesh splits into four columns and a canopy. The canopy–column seams become interface anchors at the column tops; column bases are protected.

Stop when every part that later tasks need exists with lineage and declared interfaces. Tasks that need an unaccepted decomposition wait; they do not guess parts.
