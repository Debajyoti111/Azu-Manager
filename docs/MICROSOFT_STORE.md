# Microsoft Store

The Store version is the same program as the download from the website: everything is free, every feature is in it, and the Tip button is there. It comes as an MSIX package, which Microsoft signs and which the Store installs, updates and removes. So there is no SmartScreen warning, and no certificate to buy.

The package carries the identity from Partner Center (Product management, Product identity). It must match to the letter, and the identity cannot change after the first submission:

| | |
| :--- | :--- |
| Name | `azulul.Questline` |
| Publisher | `CN=13841973-2CF8-4908-9D73-602D3941BEE9` |
| Publisher display name | `AzuBlazeStudios` |
| Package family name | `azulul.Questline_gfa5j5h3bh5hg` |
| Store ID | `9N0MV4M1VFQQ` |

## What differs from the website version

The program looks at run time whether it is in a package (`store_edition.rs`). There is no separate build.

| | Website | Microsoft Store |
| :--- | :--- | :--- |
| Data folder | `%APPDATA%\com.azulul.azu` | `%LOCALAPPDATA%\Packages\azulul.Questline_gfa5j5h3bh5hg\LocalCache\Roaming\com.azublaze.questline` |
| Uninstalling | Keeps the data unless you tick the box | **Deletes the data** |
| Updates | By hand | By the Store |
| AI assistants start | `azu-manager.exe` | `%LOCALAPPDATA%\Microsoft\WindowsApps\azulul.Questline_gfa5j5h3bh5hg\questline.exe`, which stays the same after an update |
| Firewall, for Wi-Fi sync | Windows asks the first time | Allowed by the package. Without that, Windows would ask again after each update |
| Starting it twice | Opens a second window | Shows the open window |

**Moving from the website version.** At its first start the Store version copies the website version's profiles: tasks, notes, files, pictures and passwords. If the website version is open, it asks to close it. Then it says that both now have a copy of their own, and that the website version should be uninstalled, or reminders may ring twice. Sign-ins for online sync, paired devices and AI assistant access are not copied. The two versions must not act as the same device, so these are set up again. The light or dark choice starts at the default too.

**Why not share one folder?** Windows puts files that a packaged app creates in AppData in a private folder, but lets it change files that already exist there. A shared database would end up split over two places. The capability that switches this off (`unvirtualizedResources`) needs an approval that Microsoft has refused to similar apps.

## Build the package

The **Microsoft Store** workflow builds it for each version tag and for pull requests that change it. To make one by hand, open **Actions**, **Microsoft Store**, **Run workflow**. Download `microsoft-store-package` from the run. It is unsigned on purpose: the Store signs it, and Windows does not install it before that.

The version is `1.0.<versionCode>.0`, from `versionCode` in `tauri.conf.json`. The Store wants a higher one for each upload and a last number of 0, so raise `versionCode` before each release, as for Google Play.

The workflow also installs a test-signed copy on the build machine and uses it (`scripts/test-msix.ps1`). That script trusts a new certificate, so it refuses to run on an ordinary PC.

On a PC with the Windows SDK: `scripts/make-msix.ps1 -Exe <azu-manager.exe> -OutFile <Questline.msix>`.

## Submit it

The text, pictures and answers for each page are in [brand/microsoft-store/listing.md](../brand/microsoft-store/listing.md).

1. In [Partner Center](https://partner.microsoft.com/dashboard), open Questline and choose **Start submission**.
2. Fill in **Pricing and availability**, **Properties**, **Age ratings** and **Store listings** from that file.
3. In **Packages**, upload `Questline.msix`. Only Windows Desktop should be ticked.
4. In **Submission options**, paste the reason for `runFullTrust` and the notes for certification.
5. Choose **Submit for certification**.

For an update, start a new submission, replace the package and fill in **What's new**.

To try it first with a few people, choose **Private audience** in Pricing and availability before the first submission. It cannot be chosen after the app has been public.

## Rules to keep

From the [Store Policies](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies):

- **Tips stay without anything in return** (10.8). A voluntary tip may go through a secure payment service in the browser. As soon as it gives something digital, a badge or an avatar for example, Microsoft's own purchase system is required.
- **Mention tips in the description** and declare them in Properties (10.8.4).
- **No other product's name and no price words in the search terms** (10.1.3).
- **Ask before you add a capability** to `msix/AppxManifest.xml`. Each restricted one needs a reason and can hold up the review.

## Not tried yet

- Installing and updating through the Store itself.
- A complete Google Drive sign-in, Wi-Fi sync with a real phone, and a real AI assistant app with the Store version. The build machine only checks that the app listens, and speaks to the assistant program directly.
- Clicking a reminder.
- Windows on Arm. The package is for 64-bit x86; Windows 11 on Arm runs it in emulation.
