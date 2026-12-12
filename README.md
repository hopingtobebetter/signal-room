# Signal Room

Signal Room is a local Wi-Fi word game for 4–16 players, heavily inspired by Codenames. One device hosts the game, and players join from their phone or computer browsers.

## Start the game

Install Node.js 18 or newer. On Windows, double-click `start.bat`. The first run installs Signal Room’s dependencies and requires internet access. You can also run these commands from this folder:

```sh
npm ci
npm start
```

Open [Signal Room](http://localhost:3001/) on the host computer and create a room. Keep the server running and use **Invite** to share the link or QR code with players on the same Wi-Fi. **Open TV view** shows the public board and clues on a shared screen.

Signal Room uses port 3001 by default. Set the `PORT` environment variable before starting to use another port. Room data is saved in `data/rooms/` in this folder.

## Host on an Android phone

1. Install [Termux from F-Droid](https://f-droid.org/packages/com.termux/) on the phone that will host the game. Connect it to the same Wi-Fi as the other players. The first setup requires internet access.
2. In Termux, update the packages and install Node.js, npm, Git, and GitHub CLI.

   ```sh
   pkg update
   pkg upgrade
   pkg install nodejs-lts npm git gh
   ```

3. Sign in with a GitHub account that has access to the private Signal Room repository. Follow the browser sign-in prompt, then clone and start the game. See the [GitHub CLI sign-in instructions](https://docs.github.com/en/github-cli/github-cli/authenticating-with-github-cli) if you need help.

   ```sh
   gh auth login --hostname github.com --git-protocol https --web
   gh auth setup-git --hostname github.com
   gh repo clone hopingtobebetter/signal-room ~/signal-room
   cd ~/signal-room
   npm ci --omit=dev
   npm start
   ```

4. Open the **Signal Room on Wi-Fi** address printed in Termux in the host phone’s browser. If Termux only prints a localhost address, find the phone’s IP address in Android’s Wi-Fi settings and open `http://PHONE-IP:3001/`, replacing `PHONE-IP` with that address. Create a room and use **Invite** to share the link or QR code.

Keep Termux running while you play. For later sessions, open Termux and run `cd ~/signal-room && npm start`.

## Play

- The board has 25 words in a 5 × 5 grid. Eight words belong to Cedar, eight to Ember, eight are neutral bystanders, and one is the black card.
- Each team has one guide who can see the key. The guide gives a one-word clue and a count from one to four. Each guesser can lock one vote per guess. Cards show their counts as votes come in. A card needs more than half of the eligible votes to reveal. If everyone votes and no card has a majority, the board clears the votes so the team can try again.
- Connected guessers are eligible to vote. A locked vote stays on the board if its voter disconnects. If the remaining team can settle a vote after someone goes offline, a player with a locked vote can select **Resolve vote**. Teams can pass between votes.
- A correct guess lets your team continue up to its clue count. Guessing a bystander or the other team’s word ends the turn. The black card ends the turn and reveals one of the other team’s words for them.
- The first team to reveal all eight of its words wins. A rematch keeps the roster, deals fresh words, and swaps the opening team.
- Reopen the room in the same browser to resume your seat. If the host goes offline, another player can take host controls.

Run the game rules tests with `npm test`.

See the [changelog](CHANGELOG.md) for updates.
