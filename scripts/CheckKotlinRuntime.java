import com.android.tools.r8.DiagnosticsHandler;
import com.android.tools.r8.references.ClassReference;
import com.android.tools.r8.tracereferences.TraceReferences;
import com.android.tools.r8.tracereferences.TraceReferencesCommand;
import com.android.tools.r8.tracereferences.TraceReferencesConsumer;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.ConcurrentSkipListSet;

// Check the SDK against the stdlib, embedding and modules actually packaged by the host.
class CheckKotlinRuntime implements TraceReferencesConsumer {
    private static final String MOBILE_USE = "Lio/github/mimichunterz/mobileuse/";
    private final Set<String> missing = new ConcurrentSkipListSet<>();

    private void check(TracedReference<?, ?> ref, ClassReference owner) {
        if (!ref.isMissingDefinition()) return;
        var target = owner.getDescriptor();
        if (!(target.startsWith("Lkotlin/") || target.startsWith("Lio/flutter/") || target.startsWith(MOBILE_USE))) return;
        var context = ref.getReferencedFromContext();
        var caller = context.isMethodContext() ? context.asMethodContext().getMethodReference().getHolderClass()
                : context.isFieldContext() ? context.asFieldContext().getFieldReference().getHolderClass()
                : context.asClassContext().getClassReference();
        if (caller.getDescriptor().startsWith(MOBILE_USE)) {
            missing.add(ref.getReference().toString());
        }
    }

    public void acceptType(TracedClass type, DiagnosticsHandler diagnostics) {
        check(type, type.getReference());
    }

    public void acceptField(TracedField field, DiagnosticsHandler diagnostics) {
        check(field, field.getReference().getHolderClass());
    }

    public void acceptMethod(TracedMethod method, DiagnosticsHandler diagnostics) {
        check(method, method.getReference().getHolderClass());
    }

    public static void main(String[] args) throws Exception {
        var consumer = new CheckKotlinRuntime();
        TraceReferences.run(TraceReferencesCommand.builder()
                .addLibraryFiles(Path.of(args[0]))
                .addSourceFiles(Path.of(args[1]))
                .setConsumer(consumer)
                .build());
        if (!consumer.missing.isEmpty()) throw new AssertionError(args[1] + " missing " + consumer.missing);
    }
}
