import com.android.tools.r8.DiagnosticsHandler;
import com.android.tools.r8.references.ClassReference;
import com.android.tools.r8.tracereferences.TraceReferences;
import com.android.tools.r8.tracereferences.TraceReferencesCommand;
import com.android.tools.r8.tracereferences.TraceReferencesConsumer;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.ConcurrentSkipListSet;

// Run against the final APK. Kotlin can emit stdlib calls absent from the source.
class CheckKotlinRuntime implements TraceReferencesConsumer {
    private final Set<String> missing = new ConcurrentSkipListSet<>();

    private void check(TracedReference<?, ?> ref, ClassReference owner) {
        if (!ref.isMissingDefinition() || !owner.getDescriptor().startsWith("Lkotlin/")) return;
        var context = ref.getReferencedFromContext();
        var caller = context.isMethodContext() ? context.asMethodContext().getMethodReference().getHolderClass()
                : context.isFieldContext() ? context.asFieldContext().getFieldReference().getHolderClass()
                : context.asClassContext().getClassReference();
        if (caller.getDescriptor().startsWith("Lio/github/mimichunterz/mobileuse/")) {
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
