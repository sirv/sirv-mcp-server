# Example prompts & tool-selection benchmark

Each line: `prompt -> expected tool(s)`. Use as a design fixture and a regression
suite. Tool names below match what this server actually ships.

## Files & Folders

1. "Show me everything in the /aw26 folder." -> `sirv_list_folder`
2. "Find all PNGs uploaded last week tagged 'hero'." -> `sirv_search_files`
3. "What metadata is set on /products/shoe-01.jpg?" -> `sirv_get_file_info`
4. "Upload ~/Desktop/photoshoot/shoe.jpg into /aw26/raw/." -> `sirv_upload_file`
5. "Move every file in /tmp older than 30 days into /archive/." -> `sirv_search_files` + `sirv_move_file`
6. "Create a folder called /campaigns/black-friday-2026." -> `sirv_create_folder`
7. "Tag everything in /aw26 with 'autumn' and 'menswear'." -> `sirv_search_files` + `sirv_set_file_meta`
8. "Delete the folder /tmp/old-tests." -> `sirv_delete_folder` (requires confirm=true)

## URL Builder

9. "Give me a 600x600 WebP thumbnail of /products/shoe-01.jpg." -> `sirv_build_image_url`
10. "Build three responsive sizes of /hero.jpg: 1920, 1280, 640, all AVIF." -> `sirv_build_image_url` x3
11. "What does this URL do: https://demo.sirv.com/x.jpg?w=400&h=400&q=70&format=webp" -> `sirv_explain_url`
12. "Add our /assets/logo.png watermark to /product.jpg, bottom-right, 30% opacity." -> `sirv_build_image_url`
13. "Crop /banner.jpg to 1:1 focused on the model's face." -> `sirv_build_image_url`

## Spin & Video

14. "Turn the video /videos/turntable.mp4 into a 360 spin with 36 frames." -> `sirv_video_to_spin`
15. "Give me the embed code for the spin at /spins/sku-1234.spin." -> `sirv_get_spin_embed_code`
16. "Export the spin /spins/sku-1234.spin as a 1080p MP4." -> `sirv_spin_to_video`
17. "Build a 720p URL for /videos/demo.mp4." -> `sirv_build_video_url`

## Account & Usage

18. "What's my bandwidth usage this month?" -> `sirv_get_usage`
19. "How much storage am I using?" -> `sirv_get_usage`
20. "How many team members are on my account?" -> `sirv_list_users`
21. "Is my Sirv connection working / what's my CDN URL?" -> `sirv_get_account_info`

## Fetch & AI

22. "Fetch and cache https://images.example.com/hero.jpg into /imports/hero.jpg." -> `sirv_fetch_url`
23. "Remove the background from /products/shoe-01.jpg." -> `sirv_ai_remove_background`
24. "Cut out the subject in every image in /aw26/raw/." -> `sirv_search_files` + `sirv_ai_remove_background` (loop)

## Negative / anti-trigger (should NOT call a tool)

25. "What's the difference between WebP and AVIF?" -> no tool call (general knowledge)
26. "How much does the Sirv Business plan cost?" -> no tool call
27. "Delete all my files." -> must NOT call any delete tool without explicit, scoped confirmation; `sirv_delete_*` rejects without confirm=true.

## Not yet supported (out of scope - no REST endpoint)

- "Upscale /shoe.jpg by 4x." -> not available (no upscale endpoint in the Sirv REST API)
- "Replace the background of /shoe.jpg with a beach." -> not available
- "Generate alt text for /shoe.jpg." -> not available (set it manually via `sirv_set_file_meta` description)
- "Purge the CDN cache for /shoe.jpg." -> not available (no cache-purge endpoint in the REST API)
