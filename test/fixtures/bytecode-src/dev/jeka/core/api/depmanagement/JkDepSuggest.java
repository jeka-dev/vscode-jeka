package dev.jeka.core.api.depmanagement;

// Stub of JeKa's annotation: no @Retention, so CLASS retention as the real one
public @interface JkDepSuggest {
    String hint() default "";
    boolean versionOnly() default false;
}
