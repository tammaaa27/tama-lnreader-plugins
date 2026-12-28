
￼
A community-driven plugin repository for LNReader.
Discover and use Indonesian reading sources in one place. 

￼ ￼ ￼ ￼ 

Get started · Features · Developers · Contribute 


✨ About
Tama LNReader Plugins is a community-driven plugin repository for LNReader, with a focus on Indonesian extensions.
The project provides a place to maintain plugins, test them through a web playground, and publish plugin updates for use in LNReader.
📚 Made for readers. Built for the community.
🚀 Get started
1. Add the repository to LNReader
Copy the repository URL below:
https://raw.githubusercontent.com/tammaaa27/tama-lnreader-plugins/plugins/v3.0.0/.dist/plugins.min.json
Then:
Open LNReader.
Go to the app's Sources / Extensions settings.
Find the option to add a custom plugin repository.
Paste the URL above and save.
Browse the available extensions and install the ones you want.
Menu names may vary depending on your LNReader version.
2. Start reading
Once the repository has been added, your available extensions should appear in LNReader. Choose an extension, install it, and follow the source's own instructions where needed.
💜 Features
Feature
Description
🇮🇩 Indonesian-focused
A home for Indonesian reading-source extensions.
🧩 Plugin repository
Distributes extensions for LNReader.
🧪 Web playground
Run and test plugins through the browser interface.
⚙️ Automated publishing
GitHub Actions builds and publishes plugin updates.
🤝 Community-driven
Issues and contributions help improve the project.
🛠️ For developers
Want to build, test, or improve an extension? You're welcome to explore the project.
Requirements
Node.js 22 or newer
npm
Run locally
# Clone the repository
git clone https://github.com/tammaaa27/tama-lnreader-plugins.git

# Enter the project directory
cd tama-lnreader-plugins

# Install dependencies
npm install

# Start the development playground
npm run dev:start
Open http://localhost:3000 in your browser to use the playground.
Test plugins
Before opening a pull request, run the required plugin check:
npm run check:plugin
For local mobile-app testing, use:
npm run serve:dev
For Android emulators, the local repository endpoint is:
http://10.0.2.2/.dist/plugins.min.json
See the .env.template file for the required local environment configuration.
📖 Documentation
Useful guides for getting involved:
Quick Start Guide
Plugin Development / API Reference
Testing Guide
Live Check
Komga Plugin
The documentation files are available in the repository's docs/ directory.
🤝 Contributing
Contributions, bug reports, and suggestions are welcome!
Check existing issues before reporting a problem.
Fork the repository and create a branch for your changes.
Make your changes and test your plugin.
Run npm run check:plugin.
Open a pull request with a clear description.
Please keep contributions respectful and follow the project's existing coding standards.
⚠️ Disclaimer
This project is an independent community effort and is not affiliated with or endorsed by LNReader or any content provider.
Plugins provide access to third-party websites. The availability, content, and terms of those websites are controlled by their respective owners. If you own a non-aggregator website and would like a plugin removed, please contact the maintainers through GitHub Issues or the project's Discord.
🌟 Support the project
If you find this project useful:
⭐ Give the repository a star.
🐛 Report bugs and share suggestions.
🧩 Help improve existing plugins.
📢 Share the project with other LNReader users.

Enjoy reading! 💜
Made with care by tammaaa27 and contributors.
￼
