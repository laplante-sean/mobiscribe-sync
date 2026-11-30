package local.mobiscribe.sync.companion;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import java.util.ArrayList;
import java.util.List;

/** Finds nNote backup files (*.note) under a folder the user granted with the system folder picker. */
final class NoteScanner {
    static final class NoteFile {
        final Uri uri;
        final String relPath; // e.g. "Work/Meetings.note"
        final long modified;
        final long size;

        NoteFile(Uri uri, String relPath, long modified, long size) {
            this.uri = uri;
            this.relPath = relPath;
            this.modified = modified;
            this.size = size;
        }
    }

    private NoteScanner() {}

    static List<NoteFile> scan(ContentResolver cr, Uri treeUri) {
        List<NoteFile> out = new ArrayList<>();
        walk(cr, treeUri, DocumentsContract.getTreeDocumentId(treeUri), "", 0, out);
        return out;
    }

    private static void walk(ContentResolver cr, Uri tree, String docId, String prefix, int depth, List<NoteFile> out) {
        if (depth > 8) return;
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
        String[] cols = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
                Document.COLUMN_LAST_MODIFIED, Document.COLUMN_SIZE};
        try (Cursor c = cr.query(children, cols, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String id = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                if (name == null || name.startsWith(".")) continue;
                if (Document.MIME_TYPE_DIR.equals(mime)) {
                    walk(cr, tree, id, prefix + name + "/", depth + 1, out);
                } else if (name.toLowerCase().endsWith(".note")) {
                    out.add(new NoteFile(DocumentsContract.buildDocumentUriUsingTree(tree, id), prefix + name,
                            c.isNull(3) ? 0 : c.getLong(3), c.isNull(4) ? -1 : c.getLong(4)));
                }
            }
        }
    }
}
