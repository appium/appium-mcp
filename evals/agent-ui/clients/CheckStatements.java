import com.sun.source.util.JavacTask;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

// Parse only. Compare the entire compilation unit, including any extra declarations.
class CheckStatements {
    static String parse(String encoded) throws Exception {
        String body = new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
        var file = new SimpleJavaFileObject(URI.create("string:///Test.java"), JavaFileObject.Kind.SOURCE) {
            public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                return "class Test { void test() {\n" + body + "\n} }";
            }
        };
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        var compiler = ToolProvider.getSystemJavaCompiler();
        var task = (JavacTask) compiler.getTask(null, null, diagnostics, List.of("-proc:none"), null, List.of(file));
        var tree = task.parse().iterator().next();
        return diagnostics.getDiagnostics().isEmpty() ? tree.toString() : null;
    }

    public static void main(String[] args) throws Exception {
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII));
        String expected = parse(input.readLine());
        String actual = parse(input.readLine());
        if (!expected.equals(actual)) {
            System.out.print(actual == null ? "syntax" : "lookup");
            System.exit(1);
        }
    }
}
