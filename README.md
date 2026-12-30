# 📚 Tama LNReader Plugins

<div align="center">

  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:312E81,45:6D28D9,100:DB2777&height=230&section=header&text=Tama%20LNReader%20Plugins&fontSize=42&fontColor=ffffff&fontAlignY=38&desc=Indonesian%20reading%20sources%20for%20LNReader&descAlignY=59&descSize=16" width="100%" alt="Tama LNReader Plugins banner" />

  <p><strong>Discover Indonesian novel sources. Read with LNReader.</strong></p>
  <p>A community-focused collection of reading plugins, development tools, and multi-source generators.</p>

  <p>
    <a href="https://github.com/tammaaa27/tama-lnreader-plugins/stargazers"><img src="https://img.shields.io/github/stars/tammaaa27/tama-lnreader-plugins?style=for-the-badge&logo=github&color=a78bfa" alt="Stars"></a>
    <a href="https://github.com/tammaaa27/tama-lnreader-plugins/forks"><img src="https://img.shields.io/github/forks/tammaaa27/tama-lnreader-plugins?style=for-the-badge&logo=git&color=38bdf8" alt="Forks"></a>
    <a href="https://github.com/tammaaa27/tama-lnreader-plugins/issues"><img src="https://img.shields.io/github/issues/tammaaa27/tama-lnreader-plugins?style=for-the-badge&logo=github&color=fbbf24" alt="Issues"></a>
    <a href="https://github.com/tammaaa27/tama-lnreader-plugins/blob/master/LICENSE"><img src="https://img.shields.io/github/license/tammaaa27/tama-lnreader-plugins?style=for-the-badge&color=f472b6" alt="License"></a>
  </p>

  <p>
    <a href="#-quick-install">Quick install</a> ·
    <a href="#-available-extensions">Available extensions</a> ·
    <a href="#-what-youll-find-here">Features</a> ·
    <a href="#-for-plugin-developers">Developers</a> ·
    <a href="#-documentation">Documentation</a>
  </p>

</div>

---

## 🇮🇩 About

**Tama LNReader Plugins** is an independently maintained LNReader plugin repository with a focus on Indonesian reading sources.

The repository brings together standalone plugins, reusable multi-source generators, and tools for developing and testing sources. It follows the LNReader plugin format and publishing workflow, so compatible extensions can be installed from a custom repository in the app.

> ✨ More sources to explore. One familiar reading experience.

## 🚀 Quick install

Add this repository to LNReader using the manifest URL:

<div align="center">

  **Repository URL**

  ```text
  https://raw.githubusercontent.com/tammaaa27/tama-lnreader-plugins/plugins/v3.0.0/.dist/plugins.min.json
  ```

</div>

1. Open **LNReader**.
2. Open the **Plugins** page.
3. Choose the option to add a custom plugin repository.
4. Paste the manifest URL above and confirm.
5. Refresh the repository list, then install the extensions you want.

The exact menu wording can vary between LNReader versions.

## 📚 Available extensions

The following Indonesian sources currently have standalone plugin implementations in this repository:

| Extension | Source website | Plugin source |
|:--|:--|:--|
| Archives Novel | [archtranslation.com](https://archtranslation.com/) | [archtranslation.ts](plugins/indonesian/archtranslation.ts) |
| Kaori Translation | [kaoritranslation.blogspot.com](https://kaoritranslation.blogspot.com/) | [kaoritranslation.ts](plugins/indonesian/kaoritranslation.ts) |
| Rui D | [ruidrive.com](https://www.ruidrive.com/) | [ruidrive.ts](plugins/indonesian/ruidrive.ts) |
| SakuraNovel | [sakuranovel.id](https://sakuranovel.id/) | [sakuranovel.ts](plugins/indonesian/sakuranovel.ts) |
| Zero Kaito | [zerokaito.blogspot.com](https://zerokaito.blogspot.com/) | [zerokaito.ts](plugins/indonesian/zerokaito.ts) |

**Total: 5 Indonesian extension source implementations.**

This list reflects the plugin source files currently maintained on the `master` branch. A source being listed does not guarantee that its website is online or that every feature is currently working; website changes and access restrictions can affect availability. Check the repository manifest and GitHub Actions build before installing the latest published bundle.

## 💜 What you'll find here

<table>
  <tr>
    <td width="50%">
      <h3>🇮🇩 Indonesian sources</h3>
      Reading-source plugins with an emphasis on Indonesian-language content.
    </td>
    <td width="50%">
      <h3>🧩 Standalone plugins</h3>
      Individual TypeScript plugins organized by the language of their source.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>⚡ Multi-source generators</h3>
      Shared templates for sites that use compatible themes or CMS platforms.
    </td>
    <td width="50%">
      <h3>🧪 Browser playground</h3>
      A local web interface for trying plugin functions against real websites.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>✅ Live plugin checks</h3>
      Automated checks help catch broken search, novel parsing, and chapter extraction.
    </td>
    <td width="50%">
      <h3>🔄 Automated publishing</h3>
      Build and publishing scripts generate the plugin bundle and repository manifest.
    </td>
  </tr>
</table>

## 🧑‍💻 For plugin developers

Want to add a source, fix a parser, or contribute a new generator? Start here.

### Requirements

- [Node.js 22 or newer](https://nodejs.org/)
- npm
- Basic TypeScript or JavaScript knowledge

### Set up locally

```bash
git clone https://github.com/tammaaa27/tama-lnreader-plugins.git
cd tama-lnreader-plugins

npm install
npm run dev:start
```

Open **http://localhost:3000** to use the browser playground.

### Create a plugin

1. Check `plugins/multisrc/` first. If a generator already supports the target site's theme, add the site to that generator instead of creating a duplicate standalone plugin.
2. For a standalone source, create a TypeScript file under the appropriate full-language folder in `plugins/`.
3. Follow the [plugin template](docs/plugin-template.ts) and [Plugin API](docs/docs.md).
4. Add a 96×96 PNG icon under `public/static/src/<short-language-code>/<plugin-id>/icon.png`.
5. Follow the repository's naming, versioning, runtime, and error-handling conventions in [CODING_STANDARDS.md](CODING_STANDARDS.md).

### Test your changes

Run the live check against the plugin you're changing:

```bash
npm run check:plugin -- plugins/<language>/yourPlugin.ts
```

You can also test interactively with:

```bash
npm run dev:start
```

For local app testing, use the development manifest server:

```bash
npm run serve:dev
```

For an Android emulator, the local manifest endpoint is:

```text
http://10.0.2.2/.dist/plugins.min.json
```

See [`.env.template`](.env.template) for local environment configuration and [Testing your plugin](docs/testing.md) for the full live-check behavior.

### Useful scripts

| Command | Purpose |
|:--|:--|
| `npm run dev:start` | Generate multi-source plugins and start the Vite playground |
| `npm run build:multisrc` | Generate plugin files from multi-source definitions |
| `npm run build:full` | Clean, generate, compile, and build the manifest |
| `npm run check:plugin -- <path>` | Run a live check against a plugin |
| `npm run check:sites` | Check configured source sites |
| `npm run lint` | Run ESLint |
| `npm run format:check` | Check formatting with Prettier |
| `npm run serve:dev` | Build and serve the local development manifest |

## 📖 Documentation

| Guide | Description |
|:--|:--|
| [Quick Start](docs/quickstart.md) | Create a standalone plugin or add a site to a multi-source generator |
| [Plugin API](docs/docs.md) | Plugin interfaces, methods, types, fetching, and manifest behavior |
| [Testing Tutorial](docs/website-tutorial.md) | Use the browser playground to test plugin functions |
| [Live Testing](docs/testing.md) | Run and understand `npm run check:plugin` |
| [Komga Plugin](docs/komga-plugin.md) | Configure the self-hosted Komga source |
| [Coding Standards](CODING_STANDARDS.md) | Repository conventions and review checklist |

## 🤝 Contributing

Contributions, bug reports, and source fixes are welcome!

- **Found a broken source?** [Open an issue](https://github.com/tammaaa27/tama-lnreader-plugins/issues) with the source URL and a description of what failed.
- **Have a fix or new plugin?** [Open a pull request](https://github.com/tammaaa27/tama-lnreader-plugins/pulls).
- **Before submitting:** run the live plugin check and follow [CODING_STANDARDS.md](CODING_STANDARDS.md).

For multi-source plugins, edit the generator's source definitions rather than generated plugin files. Keep unrelated generated artifacts out of commits.

## ⚠️ Disclaimer

This is an independent community project and is not affiliated with, endorsed by, or officially supported by LNReader or any third-party website.

Plugins interact with third-party websites. Their availability, content, and terms are controlled by those websites and may change without notice. Please respect each site's terms and applicable laws. Website owners can request removal of a non-aggregator source by opening an issue in this repository.

## 🙌 Credits

- [LNReader](https://github.com/LNReader/lnreader) — the reading application.
- [LNReader Plugins](https://github.com/LNReader/lnreader-plugins) — upstream project and plugin ecosystem.
- Plugin authors and contributors who help keep reading sources working.

<div align="center">

  **Happy reading! 📖💜**

  <sub>Maintained by <a href="https://github.com/tammaaa27">tammaaa27</a>.</sub>

  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:DB2777,55:6D28D9,100:312E81&height=120&section=footer" width="100%" alt="Footer decoration">

</div>
