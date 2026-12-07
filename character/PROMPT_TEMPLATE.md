# Create & Switch Custom Characters

You can create your own desktop companion character in minutes and switch between **Orcamon** and any custom character right inside **Settings → Theme** (or the menu bar tray).

## Step 1: Generate Your Character Image (Prompt Template)

Paste this prompt into any AI image generator (Gemini, Midjourney, ChatGPT/DALL-E, Flux), replacing `[CHARACTER]` and `[STYLE]`:

```text
A charming, crisp stylized desktop pet mascot of [CHARACTER] ([STYLE]),
facing right in a friendly hovering/standing pose, clean silhouette, vibrant
readable details, centered with generous padding on a PURE FLAT SOLID WHITE
(#FFFFFF) background. NO floor shadow, NO gradients, NO text, NO borders.
```

Save the generated image inside this folder, for example:
- `character/foxbot.png`

### Optional: Generate Matching Pose Variants
For even richer state animations, generate any subset of these poses using your base image as reference (same facing-right orientation, pure `#FFFFFF` background) and save them in `character/<name>-poses/`:

| Filename | State | Prompt Addition |
|---|---|---|
| `building.png` | 3+ sessions | assembling floating glowing holographic wireframe cubes and gears |
| `juggling.png` | Subagents | playfully juggling 3 glowing energy orbs in an arc |
| `sleeping.png` | Sleeping | resting peacefully with eyes closed, dimmed glow, small floating `Zzz` |
| `yawning.png` | Yawning | stretching with a cute sleepy yawn and half-closed eyes |
| `sweeping.png` | Compacting | sweeping away digital dust particles with a bright energy wave |
| `carrying.png` | Worktree | carrying a glowing holographic data crate |
| `drag.png` | Dragged | playfully surprised and wriggling in mid-air |
| `mini-sleep.png` | Mini sleep | front-facing close-up peeking up from the bottom edge with eyes closed |

## Step 2: Build & Switch to Your Character

### Option A — Directly in the App (1 Click)
1. Open **Orcamon → Settings → Theme**.
2. Click **Create Character...** and pick your saved image (e.g. `character/foxbot.png`).
3. Orcamon automatically removes the white background, generates all 31 animated states + Mini Mode, saves it under your user themes folder, and **switches to your new character immediately**.
4. Switch back to **Orcamon** (or any other saved character) anytime from **Settings → Theme** or the tray menu.

### Option B — From the Terminal
```bash
# Print a customized prompt template
npm run create-character -- --prompt --name "Foxbot" --style "cyberpunk neon fox"

# Build & install into your user themes folder
npm run create-character -- character/foxbot.png --name "Foxbot"
```
