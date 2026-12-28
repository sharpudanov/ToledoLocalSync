TOLEDO DOWNLOADER, how to use

1. Get your Toledo cookie (once, and again whenever it expires)
   - In your normal browser, open Toledo and go to the course page while logged in.
   - Press F12 and open the "Network" tab, then press F5 to reload the page.
   - Click any request to ultra.edu.kuleuven.cloud in the list (for example "outline").
   - Under "Request Headers", find the line "cookie:" and copy its whole value.
   - Paste it into a new file called cookie.txt in this folder and save.

   Treat cookie.txt like a password: it logs in as you. Don't share it or upload it
   anywhere. Delete it when you're done if you like, and logging out of Toledo
   makes it useless.

2. Run the script
   - Open this folder in File Explorer, click the address bar, type  cmd  and press Enter.
   - Type:  py toledo_download.py   and press Enter.

   Everything lands in subfolders here (Lectures, Exercise sessions, Tutoring,
   Evaluation and so on). Run it again later and it only downloads what's new.

Other courses
   Open the course on Toledo and look at the address bar. The part like _180428_1
   after /organizations/ or /courses/ is the course ID. Then run for example:
       py toledo_download.py _123456_1
   That course goes into its own subfolder.

Lecture videos are Kaltura streams, so they're not downloaded. The script writes
their titles and links to "lecture video links.txt" instead.

If it says your cookie expired, just repeat step 1.
