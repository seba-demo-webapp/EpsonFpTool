package it.rtepson.cassa;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** Espone TcpExchange alla WebView, che da sola non può aprire socket. */
@CapacitorPlugin(name = "RawTcp")
public class RawTcpPlugin extends Plugin {

    @PluginMethod
    public void exchange(PluginCall call) {
        // Thread dedicato: la stampa può durare secondi e non deve bloccare gli altri plugin.
        new Thread(() -> {
            try {
                List<TcpExchange.Step> steps = new ArrayList<>();
                JSONArray in = call.getArray("steps");
                for (int i = 0; i < in.length(); i++) {
                    JSONObject s = in.getJSONObject(i);
                    JSONArray d = s.getJSONArray("data");
                    byte[] data = new byte[d.length()];
                    for (int j = 0; j < data.length; j++) data[j] = (byte) d.getInt(j);
                    steps.add(new TcpExchange.Step(data, s.getInt("expect"), s.getInt("timeoutMs")));
                }
                JSArray replies = new JSArray();
                for (byte[] r : TcpExchange.run(call.getString("host"), call.getInt("port", 9100), 4000, steps)) {
                    JSArray bytes = new JSArray();
                    for (byte b : r) bytes.put(b & 0xff);
                    replies.put(bytes);
                }
                JSObject out = new JSObject();
                out.put("replies", replies);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        }).start();
    }
}
