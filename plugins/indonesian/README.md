# Indonesian source plugins

This directory contains independent LNReader source plugins.

| Plugin | Source |
|---|---|
| Archives Novel | https://archtranslation.com/ |
| Shinra Novel | https://shinranovel.blogspot.com/ |
| Rui D | https://www.ruidrive.com/ |
| Kaori Translation | https://kaoritranslation.blogspot.com/ |
| Zero Kaito | https://zerokaito.blogspot.com/ |

Each source has its own plugin ID and implementation. The current releases include standalone chapter sanitization and a WebView fallback for rejected chapter HTML requests. Blogger-based sources use Blogger feeds to build their catalogues and chapter lists. Archives Novel uses its novel API and chapter reader.

Rui D publishes both online-reading entries and PDF/illustration posts; the plugin should be tested against representative online titles before being considered fully verified.
