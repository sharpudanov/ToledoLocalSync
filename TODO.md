# ToledoLocalSync: TODO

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

## Later
- `resource/x-bb-blti-link` (self-tests, knowledge clips, lab reports in Integrated Lab): the links
  page opens the course page, not the item itself. The address of a single item is not known yet.
- `UNSAFE_HTML_*.html`: these small pages only wrap one link. They are still saved as files.
  Reading them needs permission for the storage server that Toledo sends us to.
