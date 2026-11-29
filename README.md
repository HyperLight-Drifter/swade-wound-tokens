# SWADE Wound Tokens

Swaps the token image of **Player Character** actors (not NPCs) to match their current Wounds.

## Setup

1. Put the token images in one folder inside your Foundry data (e.g. `tokens/party`).
2. Name them after the token name in the token settings, with one of these four endings. Any image extension works (webp, png, jpg, svg, ...):

   | Wounds | File name              |
   |--------|------------------------|
   | 0      | `<name>_healthy`       |
   | 1      | `<name>_first_wound`   |
   | 2      | `<name>_second_wound`  |
   | 3      | `<name>_third_wound`   |

   Example for an actor called "Aria Vale": `Aria Vale_healthy.webp`, `Aria Vale_first_wound.webp`, ...
   Case is ignored, and spaces, underscores and hyphens are treated as the same character.
3. Enable the module, then pick the folder in **Settings > Module Settings > SWADE Wound Tokens**.

## Behaviour

- Reacts to changes of `system.wounds.value` on Player Character actors. NPCs, vehicles and groups are ignored.
- More than 3 wounds (Incapacitated) keeps the `_third_wound` image.
- Updates the actor's linked tokens on **all** scenes, and the prototype token, so newly placed tokens are correct.
- If an image is missing, the token is left unchanged and a warning names the expected file.
- Only the active GM's client makes the changes. When the GM logs in, everything is synced once to catch up.

## Macro

```js
game.modules.get("swade-wound-tokens").api.syncAll();   // re-sync everything (e.g. after adding images)
```
