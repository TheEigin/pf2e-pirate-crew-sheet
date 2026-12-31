# PF2e Pirate Crew Sheet

A Foundry VTT module for Pathfinder 2e that adds a party ledger for pirate campaigns: Infamy, Disrepute, plunder, ports, Impositions, crew share, and battle scars.

The interface is available in **English** and **Russian**. The world language in Foundry chooses which file is used.

This module is inspired by the original *Skull & Shackles* adventure path and by the Pathfinder 2e conversion by **VaranSL**: [conversion files](https://drive.google.com/drive/folders/1ghVbvZcKh54Gb8n4zXuibMC1OGed7WPg). The sheet does not reproduce that conversion in full; it uses it as one of the sources of inspiration. It ships the crew-management tools only. It does not include adventure maps, journals, actors, or a ready-made list of Shackles ports and Impositions. The GM builds those catalogs for the campaign.

## Support

You can support the author on [Boosty](https://boosty.to/theegingm). Maps for the adventure are also available there.

## How it works

The ledger lives on the PF2e **party actor**. Public numbers (Infamy, plunder, port cards, the log) are stored on that actor. Hidden market data (true demand, glut, GM notes, secret DCs) is stored in a GM-only world setting and is never written onto the public party flag.

Open the sheet from:

- the skull button on the party header in the Actors directory
- the party sheet header
- the **Ship management** macro created on first GM load

### Overview

The Overview tab shows the ship name, hold, crew size, Infamy, Disrepute, plunder total, and reached reputation titles. Ship level follows the highest senior officer. The Infamy cap is the average officer level times the multiplier in module settings (4 by the source rules; 0 means no cap).

### Infamy and Disrepute

Infamy is earned by boasting in port. A character spends a downtime day and rolls a skill check. Deception, Intimidation, and Performance are suggested first. The DC stays hidden from players. Success raises both Infamy and Disrepute; a critical success raises them by 2. Each port can yield only a few points between reputation thresholds, and a critical failure locks that port until the next threshold.

Disrepute is the spendable half of the track. It cannot exceed Infamy. Exceptional Daring and a weekly sea sacrifice can grant Disrepute without raising Infamy, as long as Infamy is already higher.

Reputation categories start empty. The GM adds titles, Infamy thresholds, favored-port slots, discounts, trade bonuses, and the sea sacrifice. Until a category exists, the crew has no reputation title and no favored-port slots.

### Plunder

Plunder is cargo in seven categories: provisions, spices, textiles, raw goods, luxury, arms, and contraband. Each point has a Bulk cost and a gold value from settings (100 gp by default). The hold limit is measured in Bulk.

Selling takes a downtime day in the current port. The price is a percentage of the unit value. Port size, market profile, cargo type, demand, glut, favored-port status, and the sale roll all feed that percentage. Players see rumors, which the GM can open, hide, or falsify. The sale itself uses the true market.

Buying works the same way in reverse: haggle, then accept or leave the posted price. The GM can also buy or sell without a roll.

When crew share is enabled, the GM records how much plunder the crew is owed. The party pays that debt with any mix of cargo from the hold.

### Ports

The Ports tab starts empty. The GM can:

- create a port card with size, market profile, gazetteer fields, journal link, and NPC notes
- save ports into a world catalog and group them into custom regions
- import or export a JSON catalog
- moor the ship, mark favored ports, and keep crew notes

Players can moor, write crew notes, and run port activities when player editing is enabled. Only the GM creates or edits port cards and sees the true market.

### Impositions

Impositions are services bought with Disrepute. Both the category list and the service list start empty. The GM adds categories first, then entries, sets a cost, and can write spell links such as `{heal}`. Categories control unlock Infamy, half-price discounts, and trade bonuses. Lists can be imported and exported as JSON.

Ship spell DC and spell attack buttons on this tab use ship level and reputation rank, in the same way a caster uses level and proficiency.

### Battle scars

The Peg Legs & Eye Patches table can be rolled from a macro, or offered automatically when a character gains Dying. The GM can apply the resulting injury immediately or confirm it from the chat card.

### Chat and macros

Awards, sales, Infamy checks, Impositions, and injuries post chat cards. On first GM load the module creates macros for opening the sheet, awarding Infamy or plunder, and rolling battle scars.

### Optional content packs

Other modules can register a port and Imposition pack through `game.modules.get("pf2e-pirate-crew-sheet").api.content`. This module itself registers none.

## Installation

1. In Foundry VTT, open **Add-on Modules → Install Module**.
2. Paste the manifest URL from the latest GitHub release:

```
https://github.com/TheEigin/pf2e-pirate-crew-sheet/releases/latest/download/module.json
```

3. Enable **PF2e Pirate Crew Sheet** in a PF2e world.
4. Create or select a party actor, then open the ledger from the party header.

For local development, copy or symlink this folder to:

```
%localappdata%\FoundryVTT\Data\modules\pf2e-pirate-crew-sheet
```

The folder name must match the module `id`.

## Compatibility

- Foundry VTT 14, verified on 14.371
- Pathfinder Second Edition system 8.7.2
- A party actor is required

## Credits

- Original adventure path: *Skull & Shackles* by Paizo.
- Pathfinder 2e conversion by VaranSL: [Google Drive folder](https://drive.google.com/drive/folders/1ghVbvZcKh54Gb8n4zXuibMC1OGed7WPg). This module is inspired by that work and does not copy it wholesale.
- Default sheet background: a parchment texture used under a Creative Commons license.

## License

The module code is released under the MIT License. The default sheet background is a Creative Commons parchment texture and is not covered by MIT. *Skull & Shackles* is a Paizo adventure path. This module does not redistribute adventure text, maps, or a ready-made gazetteer. Game mechanics are implemented as Foundry tools for the GM's own campaign data.
