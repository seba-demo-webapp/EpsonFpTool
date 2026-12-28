package it.rtepson.cassa;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.List;

/** Scambio TCP grezzo: stesso comportamento di src/tcp.js. */
final class TcpExchange {

    static final class Step {

        final byte[] data;
        final int expect;
        final int timeoutMs;

        Step(byte[] data, int expect, int timeoutMs) {
            this.data = data;
            this.expect = expect;
            this.timeoutMs = timeoutMs;
        }
    }

    static List<byte[]> run(String host, int port, int connectTimeoutMs, List<Step> steps) throws IOException {
        List<byte[]> replies = new ArrayList<>();
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(host, port), connectTimeoutMs);
            InputStream in = socket.getInputStream();
            for (Step step : steps) {
                socket.getOutputStream().write(step.data);
                socket.getOutputStream().flush();
                socket.setSoTimeout(Math.max(1, step.timeoutMs));
                ByteArrayOutputStream reply = new ByteArrayOutputStream();
                try {
                    while (reply.size() < step.expect) {
                        int b = in.read();
                        if (b < 0) throw new EOFException("connessione chiusa");
                        reply.write(b);
                    }
                } catch (SocketTimeoutException e) {
                    // nessuna risposta: si prosegue
                }
                replies.add(reply.toByteArray());
            }
        }
        return replies;
    }

    private TcpExchange() {}
}
