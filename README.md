<p align="center">
  <img src="assets/icon.png" width="128" alt="Orcamon">
</p>

<div align="center">
  <h1>Orcamon</h1>
  <p><b>A cyber-orca desktop pet that reacts to your AI coding agents in real time.</b></p>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey?style=flat-square" alt="Platform">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square" alt="License"></a>
</div>

<p align="center">
  <img src="themes/orcamon/assets/orcamon-idle-pulse.apng" width="266" alt="Orcamon cyber-orca desktop companion">
</p>

Orcamon sits on your desktop and reflects what your AI coding agents are doing in real time: hovering when idle with cursor eye-tracking, spinning a holographic circuit ring while thinking, typing on a cyan holo-keyboard when tools run, juggling data orbs for subagents, flashing a sonar ping when a tool needs approval, and powering down into sleep when you step away.

## Features

- **Real-time agent states**: 15 core/lifecycle animated SVG states, multi-session working tiers (`typing` -> `juggling` -> `building`), subagent `conducting` mode, click/drag reactions, cursor eye-tracking, and 8-state edge-peeking Mini Mode.
- **29+ AI coding agents**: Claude Code, Codex CLI, Antigravity CLI (`agy`), Gemini CLI, Copilot CLI, Cursor Agent, Kiro, Qwen Code, opencode, CodeBuddy, WorkBuddy, Grok Build, Kimi Code CLI, Pi, OMP, OpenClaw, Hermes Agent, and custom HTTP agents.
- **Permission bubbles & session HUD**: Approve or deny tool requests from a floating cyber-ocean card or global hotkey, inspect active sessions, jump to their terminal, and review private local recaps.
- **Remote & mobile**: Approve from Telegram or Feishu/Lark, send Slack notifications, or monitor sessions from your phone with the read-only mobile PWA.
- **Themeable**: Ships with the built-in **Orcamon** theme (`themes/orcamon/`) and a starter `themes/template/` scaffold for custom user themes.

## Orcamon States

<table>
  <tr>
    <td align="center"><img src="themes/orcamon/assets/orcamon-idle-pulse.apng" width="120"><br><sub>Idle / Eye-Tracking</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-working-building.apng" width="120"><br><sub>Building (3+ Sessions)</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-working-juggling.apng" width="120"><br><sub>Juggling (Subagents)</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-working-carrying.apng" width="120"><br><sub>Carrying (Worktree)</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="themes/orcamon/assets/orcamon-working-sweeping.apng" width="120"><br><sub>Sweeping (Compacting)</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-yawning.apng" width="120"><br><sub>Yawning</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-sleeping.apng" width="120"><br><sub>Sleeping</sub></td>
    <td align="center"><img src="themes/orcamon/assets/orcamon-mini-sleep.apng" width="120"><br><sub>Mini Mode Sleep</sub></td>
  </tr>
</table>

## Create & Switch Custom Characters

Turn any single character image into a full 31-state animated desktop pet and switch between **Orcamon** and your custom characters anytime.

1. **Generate a character image** using your preferred AI image generator (full guide & optional pose prompts in [character/PROMPT_TEMPLATE.md](character/PROMPT_TEMPLATE.md)):

   ```text
   A charming, crisp stylized desktop pet mascot of [CHARACTER] ([STYLE]),
   facing right in a friendly hovering/standing pose, clean silhouette, vibrant
   readable details, centered with generous padding on a PURE FLAT SOLID WHITE
   (#FFFFFF) background. NO floor shadow, NO gradients, NO text, NO borders.
   ```

   Save the image under `character/` (for example, `character/foxbot.png`). Optional pose variants (`building.png`, `juggling.png`, `sleeping.png`, `yawning.png`, `sweeping.png`, `carrying.png`, `drag.png`, `mini-sleep.png`) can be placed in `character/<name>-poses/`.

2. **Create & switch in 1 click (In-App)**:
   - Open **Orcamon → Settings → Theme**.
   - Click **Copy Prompt Template** to copy the prompt, or click **Create Character…** and pick your saved image.
   - Orcamon removes the background, generates all 31 animated states + 9-state Mini Mode into your user themes folder, and switches to your new character immediately.
   - Switch back to **Orcamon** or any saved character anytime from **Settings → Theme** or the menu bar tray.

3. **Or create from the CLI**:

   ```bash
   # Print a customized AI prompt template
   npm run create-character -- --prompt --name "Foxbot" --style "cyberpunk neon fox"

   # Build & install a switchable character theme
   npm run create-character -- character/foxbot.png --name "Foxbot"
   ```

## Quick Start

Requires **Node.js >= 22.12.0**.

```bash
git clone https://github.com/yogacheung/orcamon.git
cd orcamon
npm install
npm start
```

### Build Installers

```bash
npm run build:mac     # macOS (.dmg + .zip)
npm run build:win:all # Windows (x64 + arm64 NSIS)
npm run build:linux   # Linux (AppImage + deb)
```

### Rebuild Orcamon Assets

All transparent sprites, animated SVGs, OS icons, and macOS menu bar tray templates are deterministically generated from `character/orcamon.png` and `character/poses/`:

```bash
npm run build:orcamon-assets
node scripts/validate-theme.js themes/orcamon
```

## Verification & Testing

```bash
npm test                                      # Full Node test suite
node scripts/validate-theme.js themes/orcamon # Theme schema & asset validator
npm run verify:electron                       # Electron binary check
```

## Attribution & License

- **Source code** is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). Derived from [clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk) by `@rullerzhou-afk` and contributors. See [NOTICE.md](NOTICE.md).
- **Orcamon character artwork** (`character/`, `themes/orcamon/assets/`, `assets/icon*`, `assets/dock-icon.png`, `assets/tray-icon*`) is copyright `@yogacheung`, all rights reserved, and is not covered by AGPL-3.0. See [assets/LICENSE](assets/LICENSE).
