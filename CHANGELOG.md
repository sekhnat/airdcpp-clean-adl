# Changelog

## 1.1.1

- Fix the extension being restarted because of a timeout when a rule is very slow with certain names
- Fix scans that fail when there are more than about 100,000 matches in a category
- Show a shortened report if there are too many matches, instead of failing to open it
- Wait longer for filelists, also when other files are being downloaded from the same user
- Show menu items also when the content of a filelist is still loading

## 1.1.0

- Scan the shares of other users from user menus, open filelists and chat commands
- Scan filelists from disk with `/cleanadl file`
- Download filelists as `.xml`

## 1.0.0

- Initial release with the rules from Clean ADL v2.07
