# Setup on a phone

You need your Google account and the one-time setup link. The link works once and for seven days. If it has expired, see [RECOVERY.md](RECOVERY.md).

1. Open the setup link and choose a passphrase of at least 12 characters. Save it in a password manager.
2. The page shows the Google steps with copy buttons, in English or Hindi:
   1. Open a new Apps Script project. If the editor is cut off, choose "Desktop site" in the Chrome menu.
   2. Paste the code into `Code.gs` and save.
   3. In Project Settings, tick "Show appsscript.json manifest file in editor".
   4. Paste the manifest into `appsscript.json` and save.
   5. Deploy, New deployment, type Web app. Keep "Execute as: Me" and "Anyone". Allow access.
   6. Open the Web app URL. It says "connected and running".
3. Go back and tap "Check connection".

Google shows a warning that the app is not verified. That is expected: it is your own script. Choose Advanced, then continue.

## What the script may do

| Permission | Why |
| --- | --- |
| Files it created in Drive | Workspace storage. It cannot see your other files. |
| Connect to outside services | Gateway, GitHub, AI providers |
| Manage its own triggers | The five-minute schedule |
| Read Google Cloud and its billing | Project, services, and whether billing is linked. It cannot change anything. |

## If Google says "This app is blocked"

People have reported this for new Apps Script projects since October 2026. It did not happen here on 2026-12-23, so this way around it has not been tried.

1. In [Google Cloud](https://console.cloud.google.com/projectcreate), create a new project. Do not link billing.
2. Set up its OAuth consent screen with yourself as the user. If the audience "Personal" is offered, choose it. With "External" in testing mode Google ends the permission after seven days, so unattended work would stop.
3. In Apps Script, Project Settings, "Change project", enter the project number of the new project.
4. Deploy again.

## Then, if you want them

- **GitHub:** More, "GitHub, Telegram and Google Cloud", Connect GitHub. Create the App, then choose which repositories it may use. They are imported read-only by themselves, and new ones follow within an hour. Under Projects you can search, select many at once, and allow changes.
- **Telegram:** same page. Create a bot with @BotFather, paste its token, open the bot and tap Start.
- **AI apps:** [CLIENTS.md](CLIENTS.md)
