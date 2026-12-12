SteelArena-Web
Experimental browser port of ReCompiled Steel

Start here
https://proeaz9-collab.github.io/ReCompiledSteel/

This build is for testing. You can reach the menus and start a two-player
match. Some robot parts and arena surfaces are missing or incorrectly shaded.
Performance varies, and Safari on iPad has not been verified.

Robot rendering
The original 2P archive supports the extended robot renderer. The launcher
checks the module hash and adapts its draw capture in memory. Your ZIP is
unchanged. Other runtime versions keep their original capture capabilities.
Lighting is approximate. Some special effects and alternate materials may
still differ on other stages and DLC models.

Before you start
Use a current browser with WebGPU and WebAssembly threads. Start with desktop
Chrome or Edge and enable hardware acceleration. Close memory-heavy tabs.
The launcher needs three local files to play.

  1. SteelArena-2P-LTO.zip, SteelArena-2P-O3.zip or ReCompiled-Steel-2P.zip.
  2. Your Xbox 360 game package.
  3. Your Title Update 3 package.

Keep the runtime ZIP intact. The other two files may be raw packages or
separate ZIPs containing one package each. The launcher reads these files
on your device. The public launcher does not supply the private runtime.
Without it, use the diagnostic checkbox to check the two game packages.

Optimized 2P runtime
Select the intact SteelArena-2P-LTO.zip in the first file picker. Look for
Wasm32 · v30 · LTO after launch. This build recompiles the translated game
and browser hooks together. The older O3 archive shows O3 instead. Both
archives support turning the crowd on or off before launch.
To compare performance, use the original ZIP with the same settings.
The game and Title Update files stay the same.

Launch
In Грати (Play), choose the runtime, game and update in that order. Wait
for validation. Enter your nickname (up to 24 characters) and press Грати.
The launcher remembers this name locally and fills it in for online rooms.
It does not rename the Xbox profile. The game requests fullscreen, with a
viewport fallback. До меню returns to the launcher without stopping play.
In Керування, choose automatic, visible or hidden touch buttons. In auto
mode a standard USB or Bluetooth controller hides touch controls. Press any
gamepad button to let the browser detect it. Toggle with Сховати / Кнопки.
The audience is visible by default. Toggle it under Графіка before play.
Use Графіка for quality, DLC та моди for add-ons, Онлайн for the lobby
and Керування for controls. Switching tabs preserves selected files.
Your browser remembers the graphics preset. Choose it before starting.
Press Enter at the title screen. Use the arrow keys to move, Z to confirm
and X to go back. Trial copies can restrict some modes.

Optional DLC and file mods
Choose up to 32 matching Xbox 360 marketplace packages (256 MiB total),
raw or one per ZIP. The installer checks the title and content type.
Availability in the game depends on the runtime and the package.
For replacement mods use ZIPs with paths matching original game files,
optionally under game/. Supported suffixes are pac, dds, xpr, xwb, xsb,
bik, wav, tga and png. The last selected archive wins for duplicate paths.
Limit across all mods is 512 files and 128 MiB uncompressed. Use trusted
mods. Executables and desktop robot.txt/OBJ mod building are unsupported.
Changes apply only to this session. Original files stay untouched.

Performance
The 2P renderer sends bone palettes and original blend weights to WebGPU.
The vertex shader moves armor and rotates normals. The CPU still checks
floor contacts for the bot and shadows. Texture hashing still checks for
changes such as damage or a new paint color.
Auto ranges from 180p to 720p. Below 18 FPS at 360p it can drop to 180p.
180p and 360p use lighter scenery shading. Choose 360p for clearer text,
540p for a balance, 720p for HD, or Ультра for fixed 1080p. This affects
render resolution, not the resolution of the source textures.
Frames submitted to WebGPU
are counted separately from guest swap requests. Neither measures latency.
3D shows the number of mesh records followed by the number of indexed
draw commands sent to WebGPU. Adjacent compatible strips share a draw.
Return to the launcher to see the counters under the canvas. CPU covers
browser frame preparation through submission. Знімок Wasm on 2P measures
the time inside PublishGuestFrame, including locking and copying data.
Game logic and animation run outside that measurement. Auto avoids reducing
resolution when most polls wait for the game and the renderer finishes fast.
Черга WebGPU measures time until
the completion callback or readback, including browser scheduling.
Порожніх опитувань counts display polls with no ready guest frame.
On supported 2P builds, VdSwap/с counts swap requests per second, including
requests that produce no new image. Ранніх кадрів counts frames taken after
an empty poll when the worker woke the renderer before the next refresh.
Those frames already count towards FPS.
Черга повна counts polls skipped because two frames were still in flight.
These percentages describe polling attempts, not GPU utilization.
If the canvas stays black, try adding ?readback to the launcher URL.
This forces a slower copy through a 2D canvas. Keep the host tab visible.

Playing against the bot (2P runtime, original TU3 menus)
Select Match Modes, then Multiplayer. The bot joins automatically and
chooses the default opponent and color. Choose your own robot, confirm
its color and press A (Z) when both sides show READY. The bot uses HUD
markers and distance, so menu replacement mods can break detection.
Only the first connected standard gamepad controls the local player.

             Move         Start   Back        A B X Y   LB RB   LT RT
Player       Arrow keys   Enter   Escape      Z X A S   Q  E    W  R

Remote play with a friend
The host needs the 2P runtime and a compatible HTTPS lobby server. GitHub
Pages only runs the launcher. There is no shared public lobby by default.
The guest needs the invite link and a nickname. Audio stays on the host.

  1. Start the game. Select До меню, then Онлайн. Enter the lobby URL.
  2. Enter a nickname, click "Створити кімнату" and send the link privately.
  3. The guest enters a nickname and clicks "Приєднатися".
  4. Both click "Я готовий". The host clicks "Почати спільну гру".
  5. Choose Multiplayer. The guest presses Enter for P2 Start and uses
     the Player 1 key layout to control the second robot.

Direct WebRTC may expose your IP address to your friend. If it fails, stop
sharing and choose "Через сервер лобі" before restarting. This fallback sends
video and P2 input through the server at up to 24 fps. Only use servers you
trust. Neither mode sends the game packages. Leave the room to end sharing.

Server operators
Use the browser branch. In web/ run npm ci and npm start under Node.js 22+.
Set LOBBY_ORIGINS=https://proeaz9-collab.github.io for this launcher.
Expose HTTPS at the domain root and support WebSocket upgrades on /room.
Keep private packages outside the server directory. Limit connections and
bandwidth at the proxy before inviting a wider audience.

Feedback
Include your device, OS, browser version, resolution, FPS, mode and the steps
that reproduce the problem. Never post your runtime ZIP, game files, tokens
or private invitation links in a bug report.

Based on the ReCompiled Steel community project and ReXGlue.
This is an unofficial community port.
