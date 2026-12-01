package sample;

import dev.jeka.core.api.depmanagement.JkDepSuggest;
import dev.jeka.core.tool.JkMultiValue;
import dev.jeka.core.tool.JkSuggest;

// Fixture of the bytecode tests: fields as KBeans declare them
public class SampleKBean extends BaseBean {

    private static final String CONSTANT_KEY = "--constant";

    public enum Mode { FAST, SAFE }

    public static class Options {

        @JkSuggest(value = {CONSTANT_KEY, "--name"}, multiValues = {"x", "y"})
        public JkMultiValue<String> all = new JkMultiValue<>();

        @JkSuggest({"--nested"})
        public JkMultiValue<Options> nested = new JkMultiValue<>();

        public Mode mode;
    }

    @JkSuggest({"17", "21", "25"})
    public String javaVersion;

    public Mode mode = Mode.FAST;

    public String plain;

    public final Options options = new Options();

    public JkMultiValue<Mode> modes = new JkMultiValue<>();

    public boolean flag;

    @JkDepSuggest(versionOnly = true, hint = "org.jacoco:org.jacoco.agent")
    public String agentVersion;

    @JkDepSuggest(versionOnly = true, hint = "one, two,three")
    public String choice;

    @JkDepSuggest(hint = "com.google.guava:")
    public String coordinate;

    public long big = 1L;  // a long constant takes two constant pool entries

    public double ratio = 0.5;
}
