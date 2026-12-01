package sample;

import dev.jeka.core.tool.JkSuggest;

public class BaseBean {

    @JkSuggest({"inherited-a", "inherited-b"})
    public String inherited;
}
