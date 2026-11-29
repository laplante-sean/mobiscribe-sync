package local.mobiscribe.sync.companion;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Minimal POSIX tar writer (ustar + GNU long names), matching what the desktop app's reader understands. */
final class TarWriter implements AutoCloseable {
    private final OutputStream out;

    TarWriter(OutputStream out) {
        this.out = out;
    }

    void add(String name, byte[] data, long mtimeMillis) throws IOException {
        byte[] nameBytes = name.getBytes(StandardCharsets.UTF_8);
        if (nameBytes.length > 100) {
            // GNU "././@LongLink" entry carries the full name.
            byte[] longName = new byte[nameBytes.length + 1];
            System.arraycopy(nameBytes, 0, longName, 0, nameBytes.length);
            writeHeader("././@LongLink", longName.length, 0, (byte) 'L');
            writeData(longName);
        }
        writeHeader(name, data.length, mtimeMillis / 1000, (byte) '0');
        writeData(data);
    }

    private void writeHeader(String name, long size, long mtimeSeconds, byte type) throws IOException {
        byte[] h = new byte[512];
        byte[] n = name.getBytes(StandardCharsets.UTF_8);
        System.arraycopy(n, 0, h, 0, Math.min(100, n.length));
        putOctal(h, 100, 8, 0644);
        putOctal(h, 108, 8, 0);
        putOctal(h, 116, 8, 0);
        putOctal(h, 124, 12, size);
        putOctal(h, 136, 12, mtimeSeconds);
        for (int i = 148; i < 156; i++) h[i] = ' ';
        h[156] = type;
        byte[] magic = "ustar\0".getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(magic, 0, h, 257, magic.length);
        h[263] = '0';
        h[264] = '0';
        long sum = 0;
        for (byte b : h) sum += (b & 0xff);
        byte[] chk = String.format("%06o\0 ", sum).getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(chk, 0, h, 148, 8);
        out.write(h);
    }

    private static void putOctal(byte[] h, int off, int len, long v) {
        byte[] s = String.format("%0" + (len - 1) + "o", v).getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(s, 0, h, off, Math.min(s.length, len - 1));
        h[off + len - 1] = 0;
    }

    private void writeData(byte[] data) throws IOException {
        out.write(data);
        int pad = (512 - (data.length % 512)) % 512;
        if (pad > 0) out.write(new byte[pad]);
    }

    @Override
    public void close() throws IOException {
        out.write(new byte[1024]); // end-of-archive marker
        out.close();
    }
}
