# Sirv MCP Server - overview

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets an
AI assistant manage a [Sirv](https://sirv.com) account in plain language.
**27 tools** covering the core platform: DAM (files & folders), image/video CDN
URLs, 360 spin, and account/usage.

Authentication uses a Sirv API Client ID/Secret (Sirv app -> Settings -> API access).
The image/video URL tools need no credentials - they construct CDN URLs locally.

## What's covered

### Files & folders (DAM)
- `sirv_search_files` - Lucene-style search (filename, tags, dates, size, metadata)
- `sirv_list_folder` - paginated folder contents
- `sirv_get_file_info` - full info + metadata for one file
- `sirv_upload_file` - upload a file from this computer (local installs only; not offered by the hosted server, which cannot read your disk)
- `sirv_fetch_url` - pull a remote URL into Sirv
- `sirv_move_file` / `sirv_copy_file` / `sirv_delete_file`
- `sirv_create_folder` / `sirv_delete_folder` / `sirv_folder_options`
- `sirv_set_file_meta` - tags, title, description (alt text), product data
- `sirv_zip_files` - bundle files/folders into a downloadable archive
- `sirv_get_signed_url` - JWT-protected/signed URLs

### Image & video URLs (local, no API call)
- `sirv_build_image_url` - resize, crop, format, quality, colortone,
  brightness/contrast/saturation/hue, blur/sharpen, rotate/flip, watermark
- `sirv_explain_url` - parse a Sirv URL into plain English
- `sirv_build_video_url`

### 360 spin
- `sirv_video_to_spin` / `sirv_spin_to_video`
- `sirv_get_spin_embed_code`
- `sirv_export_spin_360` - marketplace-ready ZIPs (Amazon, Walmart, Home Depot,
  Lowe's, Grainger, MSC)

### Account & usage
- `sirv_get_account_info` - also doubles as an auth/connectivity check
- `sirv_get_profile` - which account this connection is; ChatGPT uses it to label connected accounts
- `sirv_get_usage` - storage / bandwidth
- `sirv_list_users` / `sirv_get_user` / `sirv_get_billing_plan`

### Transports
- **stdio** - Claude Desktop, Cursor, Windsurf
- **HTTP/SSE** - hosted deployments, per-request credential headers

### Not covered
- AI tools (background removal/replace, upscale, alt-text) - excluded by choice
- Cache purge - no REST endpoint
- Lower-priority REST endpoints: account mutation, custom domains, sub-accounts,
  POI, 3D->GLB, tus resumable uploads, single-file download, over-time stats

## 10 example prompts

1. "Is my Sirv connection working, and what's my CDN URL?"
2. "Show me everything in the /aw26 folder."
3. "Find all PNGs in /products tagged 'hero' uploaded in the last 7 days."
4. "Upload ~/Desktop/shoe.jpg into /aw26/raw/."
5. "Give me a 1080x1080 WebP of /products/shoe-01.jpg cropped to the shoe's face."
6. "Tag everything in /aw26 with 'autumn' and 'menswear'."
7. "Build a sepia, slightly blurred 800px-wide version of /look.jpg."
8. "Turn the video /videos/turntable.mp4 into a 360 spin with 36 frames."
9. "Zip up /campaigns/bf2026 and give me a download link."
10. "How much storage and bandwidth am I using this month?"

See [examples/prompts.md](../examples/prompts.md) for the full tool-selection
benchmark.
