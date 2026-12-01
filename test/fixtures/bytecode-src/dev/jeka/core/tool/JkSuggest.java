package dev.jeka.core.tool;

// Stub of JeKa's annotation: no @Retention, so CLASS retention as the real one
public @interface JkSuggest {
    String[] value() default {};
    String[] multiValues() default {};
}
