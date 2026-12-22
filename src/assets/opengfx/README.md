# OpenGFX sprites

`sprites.png` holds sprites cut from [OpenGFX](https://github.com/OpenTTD/OpenGFX),
the free base graphics set for OpenTTD, by `tools/build-sprites.ts`. Some are
recoloured (train company colours, water shimmer, and bridges with OpenGFX's
own recolour sprites, as OpenTTD recolours them), and the streets that rails
run along, and those rails, are edited as described under Streets; nothing
else is changed, but for the crags (`crag0` on): OpenGFX's sub-arctic grass and
snow with the grass turned to grey stone, and its rocks laid over them.
`sprites.json` gives each sprite's rectangle in the atlas and its
offset, keyed by its OpenGFX sprite number; foundations and rocks from OpenGFX's extra
set, which have no base sprite number, are named in `tools/build-sprites.ts`.

Source: https://github.com/OpenTTD/OpenGFX, commit bdea55136ab72c9acd69c8fc761bd8088398bef1.

OpenGFX Graphics Base Set for OpenTTD, Copyright (C) 2007-2016 by the OpenGFX team.
It is free software; you can redistribute it and/or modify it under the terms of
the GNU General Public License version 2 as published by the Free Software
Foundation. See `LICENSE`. The OpenGFX source, including the original images
these sprites were cut from, is at the link above.

## Signals

The signals (`sig0` to `sig15`: OpenTTD's electric path signals, red and
green, facing each of the 8 directions) are cut unchanged from OpenTTD's own
base graphics, `media/baseset/openttd/signals.png`, with the offsets from
`signals.nfo` next to it: "Pre-signal, semaphore, and PBS graphics by Michael
Blunck". OpenTTD is free software under the GNU General Public License version 2.

Source: https://github.com/OpenTTD/OpenTTD, commit 733b5b92089726f9a06a69172e1bd2ab64443298.

## Bridges

The bridge sprites are OpenGFX's. `bridges.json` says which of them make up
each type of rail bridge (its heads, and the floor, front and pillars of each
piece of its middle), with its recolouring, as OpenTTD's
`src/table/bridge_land.h` lays them out, and gives each type's name,
lengths, price and speed from OpenTTD's `_orig_bridge` table and English
strings.

## Houses

`houses.json` lists OpenTTD's houses that fit on one tile, outside Toyland,
as OpenTTD's `src/table/town_land.h` defines them: each house's name, the
climates and town zones it is built in, and the OpenGFX sprites for its ground
and building, finished and while being built, with the box OpenTTD sorts the
building by. The snow, desert, farmland and fence sprites, and the sub-arctic
and sub-tropical replacements, are OpenGFX's too.

## Streets

The paved town roads, the roads under snow and the level crossings are
OpenGFX's base sprites. Where rails run along a street, its road and level
crossing are drawn without their centre line, as on a one-way street
(`<sprite>/plain`): each pixel of the line, and of the grey it is shaded
with, takes the road surface just across the line. The rails set into the
streets are a single pair, laid as plain track: `rail0` to `rail5` are
OpenGFX's rail overlays (base sprites 1005 to 1010), and `rail6` to
`rail9` its rails for slopes, from its extra set
(`sprites/extra/extra-sloped-tracks.pnml`), with the sleepers and the
rails' dark shading taken out, the rails drawn lighter, a dark groove under
each, and stray pixels and gaps along the rails evened out, so they run as
smooth lines on the road.

## Ships and aircraft

The ships (the Yate cargo ship, the MPS oil tanker, the MPS passenger ferry
and the Bakewell 300 hovercraft), the planes (the Sampson U52, the Coleman
Count, the FFP Dart, the Darwin 200 and the Bakewell Cotswald LB-3), the
Tricario and Guru X2 helicopters and their rotors are OpenGFX's base sprites,
8 views each, picked by OpenTTD's `_ship_sprites` (`src/ship_cmd.cpp`) and
`_aircraft_sprite` (`src/aircraft_cmd.cpp`). They are recoloured with
OpenTTD's company colours (OpenGFX's recolour sprites 775 to 790), named
`<sprite>/p<recolour sprite>`.

## OpenGFX credits

OpenGFX is created by the following people (in reverse alphabetical order):

| Name              | Realname              |
| ----------------- | --------------------- |
| Zuu               | Leif Linse            |
| Zephyris          | Richard Wheeler       |
| Varivar           | N/A                   |
| V453000           | Vaclav Benc           |
| uzurpator         | N/A                   |
| supermop          | N/A                   |
| Spaz O Mataz      | N/A                   |
| Soeb              | Stanislaw Gackowski   |
| Snail             | Jacopo Coletto        |
| skidd13           | Benedikt Brüggemeier  |
| Rubidium          | Remko Bijker          |
| Roujin            | Manuel Wolf           |
| Red*Star          | David Krebs           |
| Raumkraut         | Mel Collins           |
| Purno             | Mark Leppen           |
| planetmaker       | Ingo von Borstel      |
| PikkaBird         | David Dallaston       |
| PaulC             | Paul Charlesworth     |
| orudge            | Owen Rudge            |
| oberheumer        | N/A                   |
| northstar2        | N/A                   |
| Mr. X             | N/A                   |
| mph               | Matthew Haines        |
| molace            | Zoltán Molnár         |
| michi_cc          | Michael Lutz          |
| mb                | Michael Blunck        |
| mart3p            | N/A                   |
| LordAzamath       | Johannes Maids Aasmäe |
| lead@inbox        | Serge Saphronov       |
| Lawton27          | Jack Lawton           |
| Jonha             | N/A                   |
| Irwe              | Alexander Irwe        |
| Gwyd              | N/A                   |
| George            | N/A                   |
| Gen.Sniper        | N/A                   |
| frosch            | Christoph Elsenhans   |
| Froix             | N/A                   |
| Foobar            | Jasper Vries          |
| erikjanp          | N/A                   |
| EdorFaus          | Frode Austvik         |
| drginaldee        | N/A                   |
| DJ Nekkid         | Thomas Mjelva         |
| DanMacK           | Dan MacKellar         |
| buttercup         | N/A                   |
| bubersson         | Petr Mikota           |
| Born Acorn        | Chris Jones           |
| Brumi             | N/A                   |
| Bilbo             | N/A                   |
| BenK              | N/A                   |
| Ben_Robbins_      | Ben Robbins           |
| athanasios        | Athanasios Palaiologos|
| andythenorth      | Andrew Parkhouse      |
| AndersI           | Anders Isaksson       |
| Ammler            | Marcel Gmür           |
| 2006TTD           | Anthony Lam           |

- The monospaced characters are generated from the font Liberation Mono: https://www.redhat.com/promo/fonts/ created by Pravin Satpute and Caius Chance, released under GPL v2.

Contact: `planetmaker@openttd.org` or on `irc.oftc.net/#openttd`

A detailed list of who worked on what is available in the file [docs/authoroverview.csv](https://github.com/OpenTTD/OpenGFX/blob/master/docs/authoroverview.csv) in the source repository.
