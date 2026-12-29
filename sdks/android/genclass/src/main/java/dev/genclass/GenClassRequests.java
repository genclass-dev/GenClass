// Requests made with OkHttp (and what is built on it: Retrofit, Coil, Ktor's OkHttp engine), watched. The request goes
// on exactly as it came and its answer is handed back untouched; only the method, path, host, status and time are read.

package dev.genclass;

import java.io.IOException;
import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Add it to your OkHttp client:
 *
 * <pre>{@code OkHttpClient.Builder().addInterceptor(GenClassRequests()).build()}</pre>
 */
public final class GenClassRequests implements Interceptor {
  @Override
  public Response intercept(Chain chain) throws IOException {
    Request request = chain.request();
    long from = System.nanoTime();
    Response answer = null;
    boolean cancelled = false;
    try {
      answer = chain.proceed(request);
      return answer;
    } catch (IOException e) {
      try {
        cancelled = chain.call().isCanceled();
      } catch (Throwable old) {
        // OkHttp before 3.9 cannot say
      }
      throw e;
    } finally {
      Client c = Client.shared;
      if (c != null && !cancelled) {
        try {
          c.request(
              request.method(), request.url().host(), request.url().encodedPath(), answer == null ? 0 : answer.code(),
              (System.nanoTime() - from) / 1_000_000, answer == null ? null : answer.header("Server-Timing"));
        } catch (Throwable t) {
          Client.lost("request", t);
        }
      }
    }
  }
}
