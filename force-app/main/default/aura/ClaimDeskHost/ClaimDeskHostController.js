({
    refreshView: function (component) {
        const desk = component.find('desk');
        if (desk) {
            desk.refresh();
        }
    }
})
