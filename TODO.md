# ToledoLocalSync: TODO

## Done in 0.4.1
- Edge allows shorter paths than Firefox. Files deep inside folders were saved twice, or Edge
  opened a window that asked where to save them. The extension now keeps paths short enough.

## Done in 0.4.0
- Files called `UNSAFE_HTML_*.html` are gone. They are blocks of one document, so they are joined
  into one page with the name of the document and with the pictures inside.
- In Edge the extension gets Word, Excel and PowerPoint files itself, so they cannot end up in
  Microsoft's online viewer.
- After an update the popup asks you to reload the extension. Without that, the old background
  script used new files, and the links page only said "undefined".

## Done in 0.3.0
- Works in Edge too, from the same folder.
- Files without an ending and with a dot in the name, such as `Chapter 1.2 test`, can be saved.

## Done in 0.2.0
- External links (`resource/x-bb-externallink`) are saved in the links page. If the address
  ends in `.pdf`, `.docx` and so on, the document is downloaded too.
- YouTube and other web links inside documents are no longer saved as broken files called
  `file`, `file (2)` and so on. They are in the links page.

## To check on the real Toledo
The tests use a fake Toledo. These parts are based on how Blackboard usually works:
- Does an external link item have its address in `contentDetail["resource/x-bb-externallink"].url`?
  If not, the item is listed under "Only on Toledo" and says that Toledo gave no address.
- How often does Edge change an ending or hold a file back? That depends on what Toledo says
  about the type of each file.

- Can the extension read the HTML blocks and pictures with your login? They are on other servers
  (`alt-61d42c1e6231a.blackboard.com` and `files.blackboard.com`). If not, you get the separate
  `UNSAFE_HTML_*.html` files as before.

## Later
- `resource/x-bb-blti-link` (self-tests, knowledge clips, lab reports in Integrated Lab): the links
  page opens the course page, not the item itself. The address of a single item is not known yet.
- A document without HTML blocks is not saved as a page. Only its files and links are.
