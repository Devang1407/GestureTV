package dev.gesturetv.receiver;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.BufferedOutputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;

/**
 * Minimal ADB client for the TV's own adbd (127.0.0.1:5555): RSA auth, then
 * one shell command per stream. The signing key lives in the Android Keystore
 * (hardware-backed where available, never exportable). The first connection
 * makes the TV ask "Allow USB debugging?" once; the user accepts on the TV.
 *
 * Note: Fire OS adbd serves one network client at a time, so this and a
 * computer's `adb connect` exclude each other.
 */
final class AdbClient implements Closeable {
    static final class BusyException extends IOException {
        BusyException() { super("adb_busy"); }
    }

    static final class UnauthorizedException extends IOException {
        UnauthorizedException() { super("adb_unauthorized"); }
    }

    private static final int CNXN = 0x4e584e43, AUTH = 0x48545541, OPEN = 0x4e45504f,
            OKAY = 0x59414b4f, CLSE = 0x45534c43, WRTE = 0x45545257;
    private static final int VERSION = 0x01000000, MAX_PAYLOAD = 4096;
    private static final int AUTH_TOKEN = 1, AUTH_SIGNATURE = 2, AUTH_RSAPUBLICKEY = 3;
    private static final byte[] SHA1_DIGEST_INFO = {
            0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14};
    private static final String KEY_ALIAS = "gesturetv-adb";
    private static final String KEY_NAME = "gesturetv@firetv-receiver";

    private final Socket socket;
    private final DataInputStream in;
    private final OutputStream out;
    private int nextLocalId = 1;

    private static final class Packet {
        int cmd, arg0, arg1;
        byte[] data;
    }

    private AdbClient(Socket socket) throws IOException {
        this.socket = socket;
        this.in = new DataInputStream(socket.getInputStream());
        this.out = new BufferedOutputStream(socket.getOutputStream());
    }

    /**
     * Connects and authenticates. If the key is not yet authorized, waits up to
     * authWaitMs for the user to accept the prompt on the TV.
     */
    static AdbClient connect(String host, int port, int authWaitMs) throws Exception {
        Socket s = new Socket();
        s.setTcpNoDelay(true);
        s.connect(new InetSocketAddress(host, port), 2000);
        s.setSoTimeout(5000);
        AdbClient c = new AdbClient(s);
        try {
            c.write(CNXN, VERSION, MAX_PAYLOAD, "host::gesturetv-receiver\0".getBytes(StandardCharsets.UTF_8));
            boolean signed = false;
            while (true) {
                Packet p;
                try {
                    p = c.read();
                } catch (IOException e) {
                    // adbd closes immediately when another client holds its single slot.
                    throw signed ? e : new BusyException();
                }
                if (p.cmd == CNXN) {
                    s.setSoTimeout(5000);
                    return c;
                }
                if (p.cmd != AUTH || p.arg0 != AUTH_TOKEN) throw new IOException("unexpected adb packet");
                if (!signed) {
                    c.write(AUTH, AUTH_SIGNATURE, 0, sign(p.data));
                    signed = true;
                } else {
                    c.write(AUTH, AUTH_RSAPUBLICKEY, 0, publicKeyBlob());
                    s.setSoTimeout(authWaitMs);
                    try {
                        p = c.read();
                    } catch (SocketTimeoutException e) {
                        throw new UnauthorizedException();
                    }
                    if (p.cmd == CNXN) {
                        s.setSoTimeout(5000);
                        return c;
                    }
                    throw new UnauthorizedException();
                }
            }
        } catch (Exception e) {
            c.close();
            throw e;
        }
    }

    /** Runs one shell command and returns its output. */
    synchronized String shell(String command) throws IOException {
        int local = nextLocalId++;
        write(OPEN, local, 0, ("shell:" + command + "\0").getBytes(StandardCharsets.UTF_8));
        int remote = 0;
        StringBuilder output = new StringBuilder();
        while (true) {
            Packet p = read();
            if (p.arg1 != local) continue;
            if (p.cmd == OKAY) {
                remote = p.arg0;
            } else if (p.cmd == WRTE) {
                output.append(new String(p.data, StandardCharsets.UTF_8));
                write(OKAY, local, p.arg0, new byte[0]);
            } else if (p.cmd == CLSE) {
                if (remote != 0) write(CLSE, local, remote, new byte[0]);
                return output.toString();
            }
        }
    }

    @Override
    public void close() {
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }

    // ------------------------------------------------------------ wire format
    private void write(int cmd, int arg0, int arg1, byte[] data) throws IOException {
        ByteBuffer h = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN);
        int sum = 0;
        for (byte b : data) sum += b & 0xff;
        h.putInt(cmd).putInt(arg0).putInt(arg1).putInt(data.length).putInt(sum).putInt(~cmd);
        out.write(h.array());
        out.write(data);
        out.flush();
    }

    private Packet read() throws IOException {
        byte[] header = new byte[24];
        in.readFully(header);
        ByteBuffer h = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        Packet p = new Packet();
        p.cmd = h.getInt();
        p.arg0 = h.getInt();
        p.arg1 = h.getInt();
        int length = h.getInt();
        if (length < 0 || length > 1 << 20) throw new IOException("bad adb packet length");
        p.data = new byte[length];
        in.readFully(p.data);
        return p;
    }

    // ------------------------------------------------------------ keys
    private static KeyStore keyStore() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore");
            g.initialize(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setKeySize(2048)
                    .setDigests(KeyProperties.DIGEST_NONE)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .build());
            g.generateKeyPair();
        }
        return ks;
    }

    // adbd's token is signed as if it were a SHA-1 digest (PKCS#1 v1.5).
    private static byte[] sign(byte[] token) throws Exception {
        PrivateKey key = (PrivateKey) keyStore().getKey(KEY_ALIAS, null);
        Signature sig = Signature.getInstance("NONEwithRSA");
        sig.initSign(key);
        sig.update(SHA1_DIGEST_INFO);
        sig.update(token);
        return sig.sign();
    }

    /** Public key in Android's mincrypt RSAPublicKey layout, base64, plus a name. */
    private static byte[] publicKeyBlob() throws Exception {
        RSAPublicKey pub = (RSAPublicKey) keyStore().getCertificate(KEY_ALIAS).getPublicKey();
        BigInteger n = pub.getModulus();
        int words = 64;
        BigInteger r32 = BigInteger.ONE.shiftLeft(32);
        BigInteger n0inv = r32.subtract(n.mod(r32).modInverse(r32)).mod(r32);
        BigInteger rr = BigInteger.ONE.shiftLeft(4096).mod(n);
        ByteBuffer b = ByteBuffer.allocate(4 + 4 + words * 8 + 4).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(words).putInt(n0inv.intValue());
        for (int i = 0; i < words; i++) b.putInt(n.shiftRight(32 * i).intValue());
        for (int i = 0; i < words; i++) b.putInt(rr.shiftRight(32 * i).intValue());
        b.putInt(pub.getPublicExponent().intValue());
        String encoded = Base64.encodeToString(b.array(), Base64.NO_WRAP);
        return (encoded + " " + KEY_NAME + "\0").getBytes(StandardCharsets.UTF_8);
    }
}
