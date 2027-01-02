import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import javax.tools.*;

// Parse only. Match a click and an unconditional failure on a wrong result.
class CheckStatements {
    record Program(String click, String read, String expected) {}

    static void require(boolean condition) {
        if (!condition) throw new IllegalArgumentException();
    }

    // Only string literals and the already-read local are safe in diagnostics.
    static boolean message(ExpressionTree value, String local) {
        if (value instanceof BinaryTree join && join.getKind() == Tree.Kind.PLUS) {
            return message(join.getLeftOperand(), local) && message(join.getRightOperand(), local);
        }
        return value.getKind() == Tree.Kind.STRING_LITERAL
                || (value instanceof IdentifierTree id && id.getName().toString().equals(local));
    }

    static Program parse(String encoded) throws Exception {
        String body = new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
        var file = new SimpleJavaFileObject(URI.create("string:///Test.java"), JavaFileObject.Kind.SOURCE) {
            public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                return "class Test { void test() {\n" + body + "\n} }";
            }
        };
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        var task = (JavacTask) ToolProvider.getSystemJavaCompiler()
                .getTask(null, null, diagnostics, List.of("-proc:none"), null, List.of(file));
        var tree = task.parse().iterator().next();
        if (!diagnostics.getDiagnostics().isEmpty()) return null;
        require(tree.getTypeDecls().size() == 1);
        var members = ((ClassTree) tree.getTypeDecls().get(0)).getMembers();
        require(members.size() == 1);
        var steps = ((MethodTree) members.get(0)).getBody().getStatements();
        require((steps.size() == 2 || steps.size() == 3) && steps.get(0) instanceof ExpressionStatementTree);
        String local = null;
        String initializer = null;
        if (steps.size() == 3) {
            var binding = (VariableTree) steps.get(1);
            local = binding.getName().toString();
            require(!List.of("driver", "By", "args", "caps", "missing").contains(local)
                    && binding.getModifiers().getAnnotations().isEmpty() && binding.getInitializer() != null
                    && (binding.getType() == null || binding.getType().toString().equals("String")));
            initializer = binding.getInitializer().toString();
        }
        var check = (IfTree) steps.get(steps.size() - 1);
        require(check.getElseStatement() == null);
        StatementTree failure = check.getThenStatement();
        if (failure instanceof BlockTree block) {
            require(block.getStatements().size() == 1);
            failure = block.getStatements().get(0);
        }
        var error = (NewClassTree) ((ThrowTree) failure).getExpression();
        require(error.getIdentifier().toString().equals("AssertionError") && error.getClassBody() == null
                && error.getEnclosingExpression() == null && error.getTypeArguments().isEmpty());
        var args = error.getArguments();
        require(args.isEmpty() || (args.size() == 1 && message(args.get(0), local)));
        var negation = (UnaryTree) ((ParenthesizedTree) check.getCondition()).getExpression();
        require(negation.getKind() == Tree.Kind.LOGICAL_COMPLEMENT);
        var equals = (MethodInvocationTree) negation.getExpression();
        var select = (MemberSelectTree) equals.getMethodSelect();
        require(select.getIdentifier().contentEquals("equals") && equals.getTypeArguments().isEmpty()
                && equals.getArguments().size() == 1);
        var left = select.getExpression();
        var right = equals.getArguments().get(0);
        boolean reversed = left.getKind() == Tree.Kind.STRING_LITERAL;
        String read = (reversed ? right : left).toString();
        if (local != null) {
            require(local.equals(read));
            read = initializer;
        }
        return new Program(steps.get(0).toString(), read, (reversed ? left : right).toString());
    }

    public static void main(String[] args) throws Exception {
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII));
        try {
            Program actual = parse(input.readLine());
            if (actual == null) {
                System.out.print("syntax");
                System.exit(1);
            }
            int index = 0;
            for (String line; (line = input.readLine()) != null; index++) {
                var trusted = parse(line);
                if (actual.equals(trusted)) {
                    System.out.print(index);
                    return;
                }
            }
            System.out.print("lookup");
        } catch (ClassCastException | IllegalArgumentException e) {
            System.out.print("scope");
        }
        System.exit(1);
    }
}
